/* TAMBOUR — programmation ALSA horodatée de l'horloge MIDI (Raspberry Pi).
 *
 * Principe : les F8 ne sont jamais envoyés au réveil d'un timer. Le helper
 * calcule la date absolue de chaque impulsion et la confie ici ; la file ALSA
 * (timer haute résolution, période 100 µs) délivre chaque événement à sa date.
 * Le helper n'a donc qu'à programmer 20 à 50 ms à l'avance, avec une marge
 * confortable contre ses propres retards de réveil.
 *
 * Compilation :
 *   gcc -O2 -fPIC -shared horloge_alsa.c -lasound -lm -o libtambour_horloge.so
 *
 * API (utilisée par horloge_rtp.py via ctypes) :
 *   int    horloge_ouvrir(void);            >=0 : identifiant, <0 : code d'erreur ALSA
 *   int    horloge_envoyer(h, client, port, genre, quand);
 *            genre : 0 = clock (F8), 1 = start (FA), 2 = continue (FB), 3 = stop (FC)
 *            quand : date absolue en secondes CLOCK_MONOTONIC (time.perf_counter)
 *   int    horloge_port_valide(h, client, port);  1 = port encore présent
 *   int    horloge_fermer(h);
 */
#define _GNU_SOURCE
#include <alsa/asoundlib.h>
#include <alsa/seqmid.h>
#include <alsa/timer.h>
#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#define HORLOGE_MAX 4
#define HORLOGE_PERIODE_NS 100000u /* 0,1 ms : livraison mesurée à ±0,17 ms au pire */
#define HORLOGE_GENRES 4

typedef struct {
    int pret;
    snd_seq_t *seq;
    int client;
    int port;
    int queue;
    double decalage; /* temps de file (s) - CLOCK_MONOTONIC (s) */
    long envoyes;
    long erreurs;
} Horloge;

static Horloge horloges[HORLOGE_MAX];

static double maintenant_mono(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

static double temps_file(int h)
{
    snd_seq_queue_status_t *st;
    snd_seq_queue_status_alloca(&st);
    if (snd_seq_get_queue_status(horloges[h].seq, horloges[h].queue, st) < 0)
        return -1.0;
    const snd_seq_real_time_t *rt = snd_seq_queue_status_get_real_time(st);
    return (double)rt->tv_sec + (double)rt->tv_nsec / 1e9;
}

static void liberer(int i)
{
    Horloge *g = &horloges[i];
    if (g->seq) {
        if (g->queue >= 0)
            snd_seq_free_queue(g->seq, g->queue);
        snd_seq_close(g->seq);
    }
    memset(g, 0, sizeof(*g));
    g->queue = -1;
}

int horloge_ouvrir(void)
{
    int i, libre = -1;
    for (i = 0; i < HORLOGE_MAX; i++) {
        if (!horloges[i].seq) { libre = i; break; }
    }
    if (libre < 0)
        return -EMFILE;

    snd_seq_t *seq = NULL;
    int err = snd_seq_open(&seq, "default", SND_SEQ_OPEN_OUTPUT, SND_SEQ_NONBLOCK);
    if (err < 0)
        return err;
    snd_seq_set_client_name(seq, "TAMBOUR horloge");
    int port = snd_seq_create_simple_port(seq, "horloge",
            SND_SEQ_PORT_CAP_READ | SND_SEQ_PORT_CAP_SUBS_READ,
            SND_SEQ_PORT_TYPE_APPLICATION | SND_SEQ_PORT_TYPE_MIDI_GENERIC);
    if (port < 0) {
        snd_seq_close(seq);
        return port;
    }
    int q = snd_seq_alloc_named_queue(seq, "TAMBOUR horloge");
    if (q < 0) {
        snd_seq_close(seq);
        return q;
    }

    Horloge *g = &horloges[libre];
    memset(g, 0, sizeof(*g));
    g->seq = seq;
    g->queue = q;
    g->client = snd_seq_client_id(seq);
    g->port = port;

    snd_seq_queue_tempo_t *qt;
    snd_seq_queue_tempo_alloca(&qt);
    snd_seq_queue_tempo_set_tempo(qt, 500000); /* valeur de forme, la date réelle prime */
    snd_seq_queue_tempo_set_ppq(qt, 240);
    snd_seq_set_queue_tempo(seq, q, qt);

    snd_seq_queue_timer_t *tm;
    snd_seq_queue_timer_alloca(&tm);
    snd_timer_id_t *tid;
    snd_timer_id_alloca(&tid);
    snd_timer_id_set_class(tid, SND_TIMER_CLASS_GLOBAL);
    snd_timer_id_set_sclass(tid, SND_TIMER_SCLASS_NONE);
    snd_timer_id_set_card(tid, 0);
    snd_timer_id_set_device(tid, SND_TIMER_GLOBAL_HRTIMER);
    snd_timer_id_set_subdevice(tid, 0);
    snd_seq_queue_timer_set_id(tm, tid);
    snd_seq_queue_timer_set_type(tm, SND_SEQ_TIMER_ALSA);
    snd_seq_queue_timer_set_resolution(tm, HORLOGE_PERIODE_NS);
    err = snd_seq_set_queue_timer(seq, q, tm);
    if (err < 0) {
        liberer(libre);
        return err;
    }

    /* snd_seq_control_queue peut rendre ENOSPC alors que le drain suffit :
     * on juge sur la marche réelle de la file (temps qui avance). */
    snd_seq_control_queue(seq, q, SND_SEQ_EVENT_START, 0, NULL);
    snd_seq_drain_output(seq);
    struct timespec attente = { 0, 5000000 };
    nanosleep(&attente, NULL);
    double t1 = temps_file(libre);
    nanosleep(&attente, NULL);
    double t2 = temps_file(libre);
    if (t1 < 0 || t2 < 0 || !(t2 > t1) || t2 < 0.002) {
        liberer(libre);
        return -ENODEV;
    }
    g->decalage = t2 - maintenant_mono();
    g->pret = 1;
    return libre;
}

int horloge_envoyer(int h, int client, int port, int genre, double quand)
{
    static const int types[HORLOGE_GENRES] = {
        SND_SEQ_EVENT_CLOCK, SND_SEQ_EVENT_START,
        SND_SEQ_EVENT_CONTINUE, SND_SEQ_EVENT_STOP
    };
    if (h < 0 || h >= HORLOGE_MAX || !horloges[h].pret)
        return -EINVAL;
    if (genre < 0 || genre >= HORLOGE_GENRES)
        return -EINVAL;
    Horloge *g = &horloges[h];

    double q = quand + g->decalage;
    double qmin = maintenant_mono() + g->decalage + 0.0001;
    if (!(q > qmin))
        q = qmin;
    double entier = floor(q);
    unsigned int nsec = (unsigned int)llround((q - entier) * 1e9);
    snd_seq_real_time_t at;
    at.tv_sec = (unsigned int)entier;
    at.tv_nsec = nsec;
    if (at.tv_nsec >= 1000000000u) {
        at.tv_sec++;
        at.tv_nsec -= 1000000000u;
    }

    snd_seq_event_t ev;
    snd_seq_ev_clear(&ev);
    ev.type = types[genre];
    snd_seq_ev_set_fixed(&ev);
    snd_seq_ev_set_source(&ev, g->port);
    snd_seq_ev_set_dest(&ev, client, port);
    snd_seq_ev_schedule_real(&ev, g->queue, 0, &at);

    int err = snd_seq_event_output(g->seq, &ev);
    int drain = snd_seq_drain_output(g->seq);
    if (drain < 0) {
        g->erreurs++;
        return drain;
    }
    /* Comme pour le démarrage, un ENOSPC isolé est résolu par le drain :
     * seul un drain en échec signale une perte. */
    if (err < 0 && err != -ENOSPC) {
        g->erreurs++;
        return err;
    }
    g->envoyes++;
    return 0;
}

int horloge_port_valide(int h, int client, int port)
{
    if (h < 0 || h >= HORLOGE_MAX || !horloges[h].pret)
        return 0;
    snd_seq_port_info_t *pi;
    snd_seq_port_info_alloca(&pi);
    if (snd_seq_get_any_port_info(horloges[h].seq, client, port, pi) < 0)
        return 0;
    return 1;
}

int horloge_fermer(int h)
{
    if (h < 0 || h >= HORLOGE_MAX)
        return 0;
    liberer(h);
    return 0;
}
