#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Horloge MIDI RTP-MIDI maître pour TAMBOUR (programmation ALSA horodatée).

Principe : les F8 ne sont JAMAIS envoyés au réveil d'un timer. Le processus
calcule la date absolue de chaque impulsion (t(n) = t0 + n × intervalle) et la
confie à la file ALSA du Raspberry (timer haute résolution) via la petite
bibliothèque libtambour_horloge.so. Il ne programme que 20 à 50 ms à l'avance :
son propre réveil peut être imprécis sans que la sortie MIDI le soit.

Si la bibliothèque ALSA ou le timer haute résolution ne sont pas disponibles,
le processus retombe sur l'ancien envoi direct depuis mido.

Usage :
    horloge_rtp.py <etat_pupitre.json> <etat_horloge.json> <port iPad> [...]

Le BPM est relu dans l'état du pupitre (clé "bpm") régulièrement.
SIGTERM / SIGINT : envoie STOP (FC) à tous les iPad puis ferme les sorties.
Code de sortie : 0 arrêt demandé, 2 aucun port / perte de tous les ports.
"""
import ctypes
import json
import os
import re
import signal
import sys
import time

ETAT_PUPITRE = sys.argv[1]
ETAT_HORLOGE = sys.argv[2]
PORTS = sys.argv[3:]

_ARRET = {"demande": False}
MODE = "initialisation"

GENRES = {"clock": 0, "start": 1, "continue": 2, "stop": 3}

# Avance de programmation : les ticks sont confiés à ALSA 40 ms avant leur date.
AVANCE_MS = 40.0
# Période de relecture du tempo et de vérification des ports.
LECTURE_BPM_S = 0.05
VERIF_PORTS_S = 0.5


def _demander_arret(_signum, _frame):
    _ARRET["demande"] = True


signal.signal(signal.SIGTERM, _demander_arret)
signal.signal(signal.SIGINT, _demander_arret)


def charger_bibliotheque():
    """Charge libtambour_horloge.so placée à côté de ce script, si possible."""
    try:
        chemin = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              "libtambour_horloge.so")
        lib = ctypes.CDLL(chemin)
        lib.horloge_ouvrir.restype = ctypes.c_int
        lib.horloge_fermer.argtypes = [ctypes.c_int]
        lib.horloge_port_valide.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int]
        lib.horloge_port_valide.restype = ctypes.c_int
        lib.horloge_envoyer.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                        ctypes.c_int, ctypes.c_double]
        lib.horloge_envoyer.restype = ctypes.c_int
        return lib
    except Exception as e:
        print("Horloge RTP : bibliothèque ALSA non chargée (%s)" % e, flush=True)
        return None


def ecrire_etat(ok, erreur="", cibles=None):
    d = {"ok": bool(ok), "erreur": erreur or "", "cibles": list(cibles or []),
         "pid": os.getpid(), "mode": MODE, "avance_ms": AVANCE_MS}
    try:
        tmp = ETAT_HORLOGE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(d, f)
        os.replace(tmp, ETAT_HORLOGE)
    except Exception as e:
        print("Horloge RTP : état impossible : %s" % e, flush=True)


def lire_bpm():
    try:
        with open(ETAT_PUPITRE, "r", encoding="utf-8") as f:
            d = json.load(f)
        return max(40.0, min(240.0, float(d.get("bpm", 120))))
    except Exception:
        return 120.0


def priorite_temps_reel():
    """Priorité haute si le service tourne en root ; sinon repli sans échouer."""
    try:
        os.sched_setscheduler(0, os.SCHED_FIFO, os.sched_param(60))
        return "SCHED_FIFO"
    except Exception:
        pass
    try:
        os.nice(-10)
        return "nice -10"
    except Exception:
        return "normale"


def adresse_alsa(nom):
    """Extrait le couple client:port à la fin d'un nom de port RtMidi.

    Exemple : « rtpmidid:iPad (2) 128:3 » -> (128, 3).
    """
    m = re.search(r"(\d+):(\d+)\s*$", str(nom))
    if not m:
        return None
    return int(m.group(1)), int(m.group(2))


def main():
    global MODE
    if len(PORTS) == 0:
        ecrire_etat(False, "AUCUN iPAD RTP-MIDI")
        print("Horloge RTP : aucun port iPad fourni", flush=True)
        return 2
    try:
        import mido
    except Exception as e:
        ecrire_etat(False, "MIDI INDISPONIBLE")
        print("Horloge RTP : mido indisponible : %s" % e, flush=True)
        return 2
    priorite = priorite_temps_reel()

    # Chaque cible : nom, sortie mido (sert aussi de repli), adresse ALSA.
    cibles = []
    for nom in PORTS:
        try:
            sortie = mido.open_output(nom)
        except Exception as e:
            print("Horloge RTP : ouverture %s impossible : %s" % (nom, e), flush=True)
            continue
        adresse = adresse_alsa(nom)
        cibles.append({"nom": nom, "sortie": sortie, "adresse": adresse})
    if not cibles:
        ecrire_etat(False, "AUCUN iPAD RTP-MIDI")
        print("Horloge RTP : aucun port iPad ouvert", flush=True)
        return 2

    lib = charger_bibliotheque()
    handle = -1
    if lib is not None:
        handle = lib.horloge_ouvrir()
        if handle < 0:
            print("Horloge RTP : programmation ALSA indisponible (code %s) : "
                  "envoi direct de repli" % handle, flush=True)
            lib = None

    def adressables():
        return [c for c in cibles if c["adresse"] is not None]

    if lib is not None and not adressables():
        print("Horloge RTP : aucun nom de port ne porte d'adresse ALSA : "
              "envoi direct de repli", flush=True)
        lib = None

    MODE = "alsa" if lib is not None else "direct"

    def retirer(cible, raison=""):
        if cible in cibles:
            cibles.remove(cible)
        try:
            cible["sortie"].close()
        except Exception:
            pass
        if raison:
            print("Horloge RTP : port perdu : %s" % raison, flush=True)

    if MODE == "alsa":
        for cible in list(cibles):
            if cible["adresse"] is None:
                retirer(cible, "nom sans adresse ALSA : %s" % cible["nom"])
        if not cibles:
            ecrire_etat(False, "AUCUN PORT ADRESSABLE")
            print("Horloge RTP : aucune cible ALSA exploitable", flush=True)
            fermer()
            return 2

    def envoyer_direct(genre):
        msg = mido.Message(genre)
        en_echec = []
        for cible in list(cibles):
            try:
                cible["sortie"].send(msg)
            except Exception as e:
                en_echec.append((cible, e))
        for cible, e in en_echec:
            retirer(cible, str(e))

    def envoyer_programme(genre, quand):
        """Confie l'événement à ALSA pour la date absolue `quand` (perf_counter)."""
        en_echec = []
        for cible in list(cibles):
            adresse = cible["adresse"]
            if adresse is None:
                en_echec.append((cible, "adresse ALSA inconnue"))
                continue
            code = lib.horloge_envoyer(handle, adresse[0], adresse[1],
                                       GENRES[genre], float(quand))
            if code != 0:
                en_echec.append((cible, "ALSA code %s" % code))
        for cible, e in en_echec:
            retirer(cible, str(e))

    def fermer():
        for cible in list(cibles):
            try:
                cible["sortie"].close()
            except Exception:
                pass
        cibles[:] = []
        if lib is not None and handle >= 0:
            try:
                lib.horloge_fermer(handle)
            except Exception:
                pass

    # STOP puis START : les esclaves partent à la première impulsion utile.
    if MODE == "alsa":
        maintenant = time.perf_counter()
        envoyer_programme("stop", maintenant + 0.002)
        envoyer_programme("start", maintenant + 0.003)
    else:
        envoyer_direct("stop")
        envoyer_direct("start")
    if not cibles:
        ecrire_etat(False, "PORT RTP-MIDI PERDU")
        print("Horloge RTP : tous les ports ont échoué au démarrage", flush=True)
        fermer()
        return 2

    bpm = lire_bpm()
    intervalle = 60.0 / bpm / 24.0
    if MODE == "alsa":
        t0 = time.perf_counter() + intervalle   # date de la première impulsion
        n = 0
        prochain = t0
        prochaine_lecture = time.perf_counter() + LECTURE_BPM_S
        prochaine_verif = time.perf_counter() + VERIF_PORTS_S
        ecrire_etat(True, "", [c["nom"] for c in cibles])
        print("Horloge RTP : START %d iPad(s), %.2f BPM, priorité %s -> %s ; "
              "programmation ALSA horodatée, avance %.0f ms" % (
                  len(cibles), bpm, priorite, ", ".join(c["nom"] for c in cibles),
                  AVANCE_MS), flush=True)

        code = 0
        while not _ARRET["demande"]:
            maintenant = time.perf_counter()
            # Toutes les impulsions qui entrent dans la fenêtre d'avance sont
            # confiées à ALSA avec leur date absolue.
            limite = maintenant + AVANCE_MS / 1000.0
            if prochain < maintenant - 0.0005:
                # Retard important du processus (charge, GIL) : les impulsions
                # échues ne sont pas rattrapées en rafale, on repart proprement.
                t0 = maintenant + intervalle
                n = 0
                prochain = t0
            while prochain <= limite:
                envoyer_programme("clock", prochain)
                n += 1
                prochain = t0 + n * intervalle
            if not cibles:
                code = 2
                break

            if maintenant >= prochaine_lecture:
                nouveau = lire_bpm()
                prochaine_lecture = maintenant + LECTURE_BPM_S
                if abs(nouveau - bpm) > 1e-6:
                    # Les ticks déjà confiés à ALSA ne peuvent pas être repris :
                    # le prochain non programmé devient la nouvelle origine.
                    bpm = nouveau
                    intervalle = 60.0 / bpm / 24.0
                    t0 = prochain
                    n = 0

            if maintenant >= prochaine_verif:
                prochaine_verif = maintenant + VERIF_PORTS_S
                for cible in list(cibles):
                    adresse = cible["adresse"]
                    if adresse is not None and not lib.horloge_port_valide(
                            handle, adresse[0], adresse[1]):
                        retirer(cible, "port ALSA %d:%d disparu" % adresse)
                if cibles:
                    ecrire_etat(True, "", [c["nom"] for c in cibles])

            time.sleep(0.004)
        if not cibles:
            ecrire_etat(False, "PORT RTP-MIDI PERDU", [])
            print("Horloge RTP : tous les ports sont perdus", flush=True)
    else:
        ecrire_etat(True, "", [c["nom"] for c in cibles])
        print("Horloge RTP : START %d iPad(s), %.2f BPM, priorité %s -> %s ; "
              "envoi direct de repli" % (
                  len(cibles), bpm, priorite, ", ".join(c["nom"] for c in cibles)),
              flush=True)
        code = 0
        prochain = time.perf_counter() + intervalle
        prochaine_lecture = time.perf_counter() + 0.1
        while not _ARRET["demande"]:
            maintenant = time.perf_counter()
            if maintenant >= prochaine_lecture:
                bpm = lire_bpm()
                intervalle = 60.0 / bpm / 24.0
                prochaine_lecture = maintenant + 0.1
            reste = prochain - time.perf_counter()
            if reste > 0.0007:
                time.sleep(reste - 0.0007)
                continue
            while not _ARRET["demande"] and time.perf_counter() < prochain:
                pass
            if _ARRET["demande"]:
                break
            envoyer_direct("clock")
            if not cibles:
                ecrire_etat(False, "PORT RTP-MIDI PERDU", [])
                print("Horloge RTP : tous les ports sont perdus", flush=True)
                code = 2
                break
            prochain += intervalle
            if time.perf_counter() - prochain > intervalle * 2.0:
                prochain = time.perf_counter() + intervalle

    if code == 0:
        if MODE == "alsa":
            envoyer_programme("stop", time.perf_counter() + 0.001)
            time.sleep(0.03)   # laisse le FC partir avant de fermer la file
        else:
            envoyer_direct("stop")
        fermer()
        ecrire_etat(False, "", [c["nom"] for c in cibles])
        print("Horloge RTP : STOP", flush=True)
    else:
        fermer()
    return code


if __name__ == "__main__":
    sys.exit(main())
