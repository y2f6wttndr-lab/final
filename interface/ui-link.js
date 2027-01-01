/* TAMBOUR·5 — interface : SYNCHRO LINK (Ableton Link via LinkKit) et repli LINK TAMBOUR.
 *
 * Chemin préféré : Ableton Link (LinkKit), déjà compilé dans le module natif TambourNatif.
 * Link n'a ni maître ni ticks : les applications partagent un tempo, une grille et une
 * phase. L'état natif est lu à l'heure de rendu audio (outputHostTime = maintenant +
 * latence de sortie + tampon) ; la phase et le tempo sont suivis, jamais imposés.
 * LinkKit exige l'entitlement com.apple.developer.networking.multicast et l'autorisation
 * « Réseau local » : le transport de repli LINK TAMBOUR (Bonjour + UDP unicast, sans
 * multicast) reste utilisé quand le pont natif n'expose pas LinkKit.
 *
 * [SYNC & MIDI] L'écran réunit LINK et EXT (suivre une horloge MIDI) ; les sorties SYNC OUT
 * sont des permissions par port, indépendantes de l'autorité de tempo. En Ableton Link (LinkKit)
 * il n'y a ni maître ni esclave : tempo, grille et phase sont partagés, et tout pair peut
 * proposer un tempo ou lancer/arrêter (SYNC START/STOP de LinkKit). Le repli LINK TAMBOUR
 * (transport local Bonjour/UDP) garde, lui, son rôle MAÎTRE/ESCLAVE et sa grille à 16 temps
 * pour les bancs et les anciens iPad : ce rôle n'est visible que dans le sous-menu « Repli local ».
 *
 * [VERROU RAPIDE] La grille suit le iPad en lecture qui a lancé la session (référence
 * annoncée dans chaque message, la plus petite en cas de démarrages simultanés). Quand CE
 * iPad devient la référence, sa grille est recalée sur son transport : plus de poursuite
 * d'une phase arbitraire au départ. Pendant la pré-lecture (les 80 ms avant le premier son),
 * un écart de phase connu est rattrapé par un seul décalage, sans altérer le tempo audible.
 * Ensuite la correction reste fine et bornée. La phase de la référence est rapportée au
 * présent par un échange de dates à quatre temps (comme NTP) entre les deux iPad : le
 * délai réseau est MESURÉ (RTT) et le décalage entre leurs deux horloges performance.now()
 * est estimé, sans comparer des heures murales qui ne sont pas sur la même base. Les dates
 * sont prises au moment où la phase est comparée, après les appels au pont Capacitor.
 * Les iPad n'ont pas besoin d'avoir le même timeOrigin ni la même latence Wi-Fi.
 * [PHASE AUDIBLE] La grille n'est plus comparée à la position de RENDU (beat()) mais à
 * la position que le haut-parleur joue réellement : TB.transport.beatAudible(tPerf)
 * compense la latence de sortie de chaque iPad et la quantification de ctx.currentTime
 * par blocs. Le décalage (ms) reste le réglage fin d'une différence de sortie audio.
 * Sur PC (Chrome), le module natif n'existe pas : LINK reste « indisponible ici ».
 * Réglages : RÉGLAGES › SYNCHRO. Le voyant de l'afficheur BPM montre toujours le mode actif
 * (OFF, LINK et le nombre d'appareils, ou MIDI).
 * Licence : GPL-3.0 (voir CREDITS.md).
 */
const LINK = (() => {
  'use strict';
  const P = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.TambourNatif) || window.TAMBOUR_LINK_ESSAI || null;
  // Dans l'application, ST.syncMode est toujours défini. Le repli LINK ne sert qu'aux anciens bancs
  // d'essai qui exécutent ce seul module sans interface ni état ST.
  const syncReg = () => (typeof ST !== 'undefined' && ST.sync) ? ST.sync : null;
  const modeActif = () => {
    const s = syncReg();
    if (s) return s.link ? 'link' : s.ext ? 'midi' : 'off';
    if (typeof ST !== 'undefined' && typeof ST.syncMode === 'string') return ST.syncMode;
    return 'link';
  };
  // [REPLI LOCAL · RÔLE] 'master' / 'slave' : sert uniquement au transport local LINK TAMBOUR.
  // LinkKit n'a pas de maître : son chemin n'utilise jamais ce rôle.
  const roleRepli = () => {
    const s = syncReg();
    if (s && s.repliRole != null) return s.repliRole === 'slave' ? 'slave' : 'master';
    if (typeof ST === 'undefined' || ST.syncRole == null) return 'auto';
    return ST.syncRole === 'slave' ? 'slave' : 'master';
  };
  const GRID = 16;   // cycle commun aux quanta 4, 8 et 16 temps
  // Ancien modèle (v7) : latence supposée constante. Il ne sert plus qu'avec un pair d'une
  // version antérieure qui n'envoie pas ses dates `ts` / `ack`. Avec les pairs v8, la
  // latence et le décalage d'horloge sont mesurés par l'échange RTT ci-dessous.
  const LATENCE_LINK_MS = 3;
  const HORLOGE_ECHANTILLONS = 48;   // ~1,6 s à 30 Hz : amortit la gigue, suit une dérive lente
  const L = { on: false, st: null, quantum: 4, offset: 0, err: '', busy: false };
  let startStopVoulu = false;
  try {
    const o = JSON.parse(STORE.lireTexte('tambour5.link') || '{}');
    L.quantum = o.quantum || 4; L.offset = o.offset || 0;
    if (o.ss === true) startStopVoulu = true;
  } catch (e) { /* rien */ }
  // Le mode lui-même vit uniquement dans ST.syncMode (RÉGLAGES › SYNCHRO). Ici on ne garde que les
  // réglages propres au transport LINK (quantum, décalage, lecture partagée).
  const keep = () => { try { STORE.ecrireTexte('tambour5.link', JSON.stringify({ quantum: L.quantum, offset: L.offset, ss: startStopVoulu })); } catch (e) { /* rien */ } };
  // [SYNC & MIDI] le décalage et le Start/Stop partagé vivent dans ST.sync ; le module LINK les relit
  // à chaque usage (les anciens bancs sans ST.sync gardent L.offset / startStopVoulu).
  const ssVoulu = () => { const s = syncReg(); return s ? s.linkStartStop !== false : startStopVoulu; };
  const offsetMsActif = () => {
    const s = syncReg();
    if (s && Number.isFinite(+s.linkOffsetMs)) return Math.max(-200, Math.min(200, Math.round(+s.linkOffsetMs)));
    return L.offset;
  };
  const wrap = (x, q) => { x = ((x % q) + q) % q; return x > q / 2 ? x - q : x; };
  const phase16 = (x) => { x = ((x % GRID) + GRID) % GRID; return x; };
  const newer = (n, by, nRef, byRef) => n > nRef || (n === nRef && String(by) > String(byRef));
  const errText = (e) => String((e && e.message) || e || 'ERREUR INCONNUE');
  // Position que le haut-parleur joue à l'instant t (performance.now) : le moteur
  // compense la latence de sortie propre à cet iPad et la quantification de currentTime.
  // Repli sur beat() seulement si un vieux moteur n'a pas encore beatAudible().
  const beatAudible = (t) => {
    const tr = TB.transport;
    return tr && typeof tr.beatAudible === 'function' ? tr.beatAudible(t) : tr.beat();
  };
  // Une mesure RTT à quatre dates : t1 = notre envoi, t2 = réception chez le pair,
  // t3 = envoi de sa réponse (le champ `ts` de son message), t4 = notre réception.
  //   décalage (horloge du pair − la nôtre) = ((t2 − t1) + (t3 − t4)) / 2
  //   RTT = (t4 − t1) − (t3 − t2)
  // Le RTT sert de contrôle (une mesure aberrante est rejetée) ; le décalage est la
  // moyenne élaguée des derniers échantillons, voir plus bas.
  function majHorloge(id, offset, rtt) {
    if (!Number.isFinite(offset) || !Number.isFinite(rtt) || rtt < 0 || rtt > 5000) return;
    let h = R.horloges[id];
    if (!h) h = R.horloges[id] = { echantillons: [], offset: 0, rtt: 0 };
    if (h.echantillons.length && Math.abs(offset - h.offset) > 100) h.echantillons = [];
    h.echantillons.push({ o: offset, rtt });
    if (h.echantillons.length > HORLOGE_ECHANTILLONS) h.echantillons.shift();
    // Moyenne élaguée de TOUS les échantillons : son erreur décroît avec le nombre de
    // mesures. Un tri par RTT favoriserait une asymétrie temporaire ; on coupe seulement
    // les quarts extrêmes pour écarter une mesure aberrante.
    const os = h.echantillons.map((x) => x.o).sort((a, b) => a - b);
    const coupe = Math.floor(os.length / 4);
    const garde = os.slice(coupe, os.length - coupe);
    h.offset = garde.reduce((s, v) => s + v, 0) / garde.length;
    h.rtt = h.echantillons.reduce((m, x) => Math.min(m, x.rtt), Infinity);
  }
  // Heure murale haute résolution, uniquement pour le champ `tw` du protocole (compatibilité
  // avec les anciens pairs). Elle n'est plus utilisée pour comparer la phase entre iPad :
  // d'un iPad à l'autre, performance.timeOrigin peut être décalé de plusieurs dizaines de ms.
  const horlogeMurale = (tPerf) => (Number.isFinite(performance.timeOrigin) && performance.timeOrigin > 0
    ? performance.timeOrigin + tPerf : Date.now());

  // ---- état de session (le transport natif ne fait que convoyer les messages) ----
  const R = {
    id: '', running: false, error: '', peers: [], leader: '',
    // grille de la référence (0 à 15 temps) et horloge locale de cette grille
    grid: 0, gridBpm: 0, lastTick: 0, lastPlaying: false,
    // événements horodatés par un compteur de Lamport : (n, by) départage les égalités
    tempo: { n: 0, by: '', bpm: 120 },
    play: { n: 0, by: '', playing: false },
    startStop: ssVoulu(), appliedTo: null, appliedAt: 0,
    // horloges : par pair, échantillons { o: horloge du pair − horloge locale (ms), rtt }
    // recus : dernière date d'envoi reçue de chaque pair, avec son instant de réception
    // local (ms, performance.now) ; envois : dates des messages qu'on a émis (pour ne
    // répondre qu'à une date réellement envoyée par nous).
    horloges: Object.create(null), recus: Object.create(null), envois: [], diag: {}, phaseErrorMs: null,
  };
  let boucle = 0, generation = 0;

  function viderMesuresHorloge() {
    R.horloges = Object.create(null); R.recus = Object.create(null); R.envois = []; R.phaseErrorMs = null;
    for (const q of R.peers) { delete q.ack; }
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) viderMesuresHorloge(); });
  }

  function resetSession(id) {
    R.id = id || R.id;
    R.tempo = { n: 0, by: R.id, bpm: TB.S.bpm };
    R.play = { n: 0, by: R.id, playing: !!TB.playing };
    R.gridBpm = TB.S.bpm;
    const t0 = performance.now();
    const b = beatAudible(t0);
    R.grid = phase16(b == null ? 0 : b);
    R.lastTick = t0;
    R.lastPlaying = !!TB.playing;
    R.appliedTo = null; R.peers = []; R.leader = '';
    R.horloges = Object.create(null); R.recus = Object.create(null); R.envois = [];
    R.diag = {}; R.phaseErrorMs = null;
    R.startStop = ssVoulu(); R.running = true; R.error = '';
  }
  function etatEteint() {
    return { active: true, enabled: false, connected: false, peers: 0, tempo: TB.S.bpm, phase: R.grid % L.quantum,
      playing: !!TB.playing, startStop: R.startStop, quantum: L.quantum, hostMs: performance.now() };
  }
  function validPeer(p) {
    return !!p && typeof p.id === 'string' && p.id.length > 0 && p.id !== R.id
      && Number.isFinite(p.tn) && typeof p.tb === 'string' && Number.isFinite(p.tv) && p.tv >= 20 && p.tv <= 420
      && Number.isFinite(p.gp) && Number.isFinite(p.pn) && typeof p.pb === 'string' && (p.pv === 0 || p.pv === 1)
      && (p.ss === 0 || p.ss === 1) && Number.isFinite(p._ageMs)
      && Number.isFinite(p.tw) && (p.pl === 0 || p.pl === 1) && typeof p.rf === 'string'
      && (p.mr === undefined || p.mr === 0 || p.mr === 1);
  }

  // ---- Ableton Link (LinkKit) : chemin préféré quand le pont natif le propose. ----
  // Le LINK TAMBOUR local (Bonjour/UDP) ci-dessus reste le repli : pont sans LinkKit ou
  // anciens bancs d'essai. Link n'a ni maître ni ticks : on lit tempo, grille et phase
  // partagés dans l'état natif, calculé par ABLLinkBeatAtTime à l'heure de rendu audio.
  const K = { on: false, st: null, err: '', busy: false, sent: 0, wasPlaying: false, linkPlaying: false, boucle: 0, tempoEnvoye: 0, playEnvoye: 0, init: false };
  const kitDispo = () => {
    const p = P();
    return !!(p && p.linkEnable && p.linkState && p.linkSetTempo && p.linkSetEnabled);
  };
  const kitMode = () => modeActif() === 'link';
  async function kitTick() {
    if (K.busy || !kitDispo()) return;
    K.busy = true;
    try {
      const p = P();
      let s; try { s = await p.linkState({ quantum: L.quantum }); } catch (e) { K.err = errText(e); return; }
      const recu = performance.now();
      const peers = s ? (s.peers | 0) : 0;
      // `recuMs` : instant JS de la lecture Link. L'horloge MIDI dérivée de Link
      // extrapole le beat depuis cet instant (la lecture native a jusqu'à 33 ms).
      // [SYNC & MIDI] LinkKit n'a pas de maître : tous les pairs sont égaux. Le rôle
      // MAÎTRE/ESCLAVE n'existe que dans le repli local LINK TAMBOUR.
      K.st = s ? Object.assign({}, s, { recuMs: recu, role: '', master: false, masterId: '', conflit: false }) : s;
      K.on = !!(s && s.enabled && s.active);
      TB.sync.set('link', kitMode() && K.on && peers > 0);
      if (!s || !s.active || !s.enabled || !kitMode()) return;
      // Premier relevé après activation : avec des pairs on adopte la session (tempo + lecture) ;
      // sans pair la session n'existe pas encore, on y publie l'état local.
      if (K.init) {
        K.init = false;
        if (peers > 0) {
          if (Number.isFinite(+s.tempo) && Math.abs(s.tempo - TB.S.bpm) > 0.004) { try { TB.setBpm(s.tempo); } catch (e) { /* rien */ } }
          K.sent = Number.isFinite(+s.tempo) ? s.tempo : TB.S.bpm;
          K.tempoEnvoye = recu;
          if (s.startStop && s.playing !== !!TB.playing) {
            try {
              if (typeof CTRL.transportDistant === 'function') CTRL.transportDistant(!!s.playing);
              else CTRL.fire(s.playing ? 'play' : 'stop');
            } catch (e) { /* rien */ }
            K.wasPlaying = !!s.playing;
          } else K.wasPlaying = !!TB.playing;
          K.linkPlaying = !!s.playing;
          K.playEnvoye = recu;
        } else {
          if (s.startStop && s.playing !== !!TB.playing) {
            try { await p.linkSetPlaying({ playing: !!TB.playing }); K.playEnvoye = recu; } catch (e) { /* rien */ }
          }
          K.wasPlaying = !!TB.playing;
          K.linkPlaying = !!s.playing;
        }
      }
      // TEMPO : tout pair publie un changement local ; tous suivent la session.
      const bpm = TB.S.bpm;
      if (Math.abs(bpm - K.sent) > 0.004) {
        K.sent = bpm;
        K.tempoEnvoye = recu;
        try { await p.linkSetTempo({ bpm }); } catch (e) { /* rien */ }
      }
      const attendreTempo = recu - (K.tempoEnvoye || 0) < 600;
      if (peers > 0 && s.tempo && !attendreTempo) {
        if (Math.abs(s.tempo - TB.S.bpm) > 0.004) { try { TB.setBpm(s.tempo); } catch (e) { /* rien */ } }
        K.sent = s.tempo;
      }
      // LECTURE / ARRÊT : tout pair publie son geste local ; une variation venue de la session
      // s'applique par transportDistant (elle traverse le verrou local d'un esclave EXT/repli).
      const partage = !!s.startStop;
      const joue = !!TB.playing;
      if (partage) {
        if (joue !== K.wasPlaying) {
          K.linkPlaying = joue;
          K.playEnvoye = recu;
          K.wasPlaying = joue;
          try { await p.linkSetPlaying({ playing: joue }); } catch (e) { /* rien */ }
        }
        const attendreJeu = recu - (K.playEnvoye || 0) < 600;
        const changeSession = s.playing !== K.linkPlaying;
        if (peers > 0 && !attendreJeu && changeSession) {
          K.linkPlaying = !!s.playing;
          if (s.playing !== TB.playing) {
            try {
              if (typeof CTRL.transportDistant === 'function') CTRL.transportDistant(!!s.playing);
              else CTRL.fire(s.playing ? 'play' : 'stop');
            } catch (e) { /* rien */ }
          }
          K.wasPlaying = !!s.playing;
        }
      } else {
        K.linkPlaying = !!s.playing;
      }
      K.wasPlaying = !!TB.playing;
      // PHASE : la position Link est lue À L'HEURE DE RENDU par le natif (outputHostTime =
      // maintenant + latence de sortie + tampon). On la compare à la position que le
      // haut-parleur joue réellement, puis on ne corrige que par petits pas.
      const b = beatAudible(performance.now());
      if (b == null || !TB.playing || !peers) { K.err = ''; return; }
      const q = L.quantum || 4, beatSec = 60 / Math.max(20, +TB.S.bpm || (s.tempo || 120));
      const lp = s.phase + offsetMsActif() / 1000 / beatSec;
      const diff = wrap(lp - (b % q), q);
      if (Math.abs(diff) >= 0.002) {
        const shift = Math.max(-0.0035, Math.min(0.0035, -diff * beatSec * 0.5));
        TB.transport.shift(shift);
      }
      K.err = '';
    } catch (e) { K.err = errText(e); } finally { K.busy = false; }
  }
  function kitDemarrer() {
    if (K.boucle) return;
    const pas = async () => { await kitTick(); K.boucle = setTimeout(pas, (K.on && kitMode()) ? 33 : 700); };
    K.boucle = setTimeout(pas, 0);
  }
  async function kitSetEnabled(on) {
    const p = P();
    if (!p || !kitDispo()) return false;
    try {
      if (on) {
        await p.linkEnable({ on: true, quantum: L.quantum });
        if (p.linkSetEnabled) {
          const r = await p.linkSetEnabled({ on: true });
          K.on = !!(r && r.enabled);
          if (!K.on) { K.err = 'LinkKit n’a pas pu être activé'; return false; }
        }
        // Lecture/arrêt partagés : réglage ST.sync.linkStartStop (vrai par défaut).
        if (p.linkSetStartStop) { try { await p.linkSetStartStop({ on: ssVoulu() }); } catch (e) { /* rien */ } }
        K.sent = 0; K.tempoEnvoye = 0; K.playEnvoye = 0; K.linkPlaying = false;
        K.wasPlaying = !!TB.playing;
        // Premier relevé : adopter la session si des pairs existent, sinon publier l'état local.
        K.init = true;
      } else {
        try { if (p.linkSetEnabled) await p.linkSetEnabled({ on: false }); } catch (e) { /* rien */ }
        try { await p.linkEnable({ on: false }); } catch (e) { /* rien */ }
        K.on = false;
        K.st = K.st ? Object.assign({}, K.st, { enabled: false, peers: 0 }) : { active: false, enabled: false, peers: 0 };
        K.sent = 0; K.wasPlaying = false; K.linkPlaying = false; K.tempoEnvoye = 0; K.playEnvoye = 0; K.init = false;
        TB.sync.set('link', false);
      }
      kitDemarrer();
      await kitTick();
      return true;
    } catch (e) { K.err = errText(e); return false; }
  }
  async function kitSetStartStop(on) {
    const p = P(); if (!p || !p.linkSetStartStop) return false;
    try {
      await p.linkSetStartStop({ on: !!on });
      if (K.st) K.st = Object.assign({}, K.st, { startStop: !!on });
      K.err = '';
      return true;
    } catch (e) { K.err = errText(e); return false; }
  }
  async function kitActivate() {
    if (modeActif() !== 'link') return true;
    if (K.on) { kitDemarrer(); return true; }
    return kitSetEnabled(true);
  }
  // [LINK] ouvre le panneau de réglages officiel de LinkKit (Link, Sync Start/Stop,
  // appareils connectés). Il sert aussi de secours si l'activation automatique échoue.
  async function openSettings() {
    const p = P();
    if (!p || !p.linkSettings) return false;
    try { const r = await p.linkSettings(); K.err = ''; return !!(r && r.shown); } catch (e) { K.err = errText(e); return false; }
  }

  async function tick() {
    if (kitDispo()) return kitTick();
    if (L.busy) return;
    const p = P();
    if (!p || !p.localLinkPoll || !p.localLinkSend) { TB.sync.set('link', false); return; }
    if (modeActif() !== 'link') { TB.sync.set('link', false); R.lastPlaying = !!TB.playing; return; }
    L.busy = true;
    const g = generation;
    try {
      if (!L.on) { L.st = etatEteint(); TB.sync.set('link', false); R.lastPlaying = !!TB.playing; return; }
      let polled;
      const avantPoll = performance.now();
      try { polled = await p.localLinkPoll(); } catch (e) { if (g === generation) L.err = errText(e); return; }
      if (g !== generation || !L.on || !polled) return;
      const apresPoll = performance.now();
      if (R.id && polled.id && R.id !== polled.id) return;   // ancien transport : on attend le nouveau
      if (!R.id && typeof polled.id === 'string') {
        R.id = polled.id; R.tempo.by = R.tempo.by || R.id; R.play.by = R.play.by || R.id;
      }
      R.running = !!polled.running;
      R.error = typeof polled.error === 'string' ? polled.error : '';
      R.diag = polled.diag && typeof polled.diag === 'object' ? polled.diag : {};
      const peers = [];
      const recus = Object.create(null), vus = new Set();
      // Le snapshot natif de `_ageMs` est pris pendant l'await. La moitié du trajet
      // JS → natif → JS est le meilleur estimateur du temps écoulé après ce snapshot.
      const demiPont = Math.max(0, Math.min(50, apresPoll - avantPoll)) / 2;
      if (Array.isArray(polled.peers)) for (const raw of polled.peers) {
        if (!validPeer(raw)) continue;
        raw.gp = phase16(raw.gp); peers.push(raw); vus.add(raw.id);
        // Date locale de réception de ce message, ramenée sur performance.now().
        // Le pair la renverra dans son champ `ack` pour notre échange à quatre dates.
        // t4 est l'instant où CE message est réellement arrivé (le snapshot `_ageMs`
        // date la réception ; le moment du poll, plus tard, ne doit pas entrer dans le RTT).
        const t4 = Number.isFinite(raw.ts) ? apresPoll - demiPont - Math.max(0, Number(raw._ageMs)) : NaN;
        if (Number.isFinite(t4)) recus[raw.id] = { s: raw.ts, t: t4 };
        // `ack` d'un pair : il contient la date t1 d'un de nos envois et la date t2 à
        // laquelle lui l'a reçu. `raw.ts` est sa date d'envoi t3, t4 notre réception.
        if (Array.isArray(raw.ack) && Number.isFinite(raw.ts)) {
          for (const a of raw.ack) {
            if (!a || a.i !== R.id || !Number.isFinite(a.s) || !Number.isFinite(a.r)) continue;
            if (!R.envois.some((x) => x === a.s)) continue;   // date que nous avons vraiment émise
            const rtt = (t4 - a.s) - (raw.ts - a.r);
            majHorloge(raw.id, ((a.r - a.s) + (raw.ts - t4)) / 2, rtt);
          }
        }
      }
      for (const id of Object.keys(R.horloges)) if (!vus.has(id)) delete R.horloges[id];
      R.recus = recus;
      R.envois = R.envois.filter((t) => apresPoll - t < 5000);
      R.peers = peers;
      const now = apresPoll;
      // Retour au premier plan : les dates et échantillons accumulés avant la veille ne doivent pas
      // influencer le tempo, la phase ou le RTT au réveil.
      if (R.lastTick && now - R.lastTick > 2000) viderMesuresHorloge();

      // [SYNCHRO · RÔLE] rôle explicite : le maître principal est le plus petit identifiant parmi
      // les appareils qui se déclarent MAÎTRE ; les autres se comportent en esclaves. Le mode
      // automatique (sans ST, anciens bancs) garde le comportement historique.
      const role = roleRepli();
      let principal = null;
      if (role !== 'auto') {
        const candidats = [];
        if (role === 'master') candidats.push({ id: R.id, self: true });
        for (const q of peers) if (q.mr === 1) candidats.push({ id: q.id, self: false, peer: q });
        candidats.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        principal = candidats[0] || null;
      }
      const estMaitre = role !== 'auto' && !!(principal && principal.self);
      const maitrePair = principal && !principal.self ? principal.peer : null;
      const conflitMaitre = role === 'master' && !estMaitre && !!principal;

      // ---- 1. grille : intègre le temps écoulé (pas de dérive due aux timers) ----
      let dt = (now - R.lastTick) / 1000; if (!(dt > 0)) dt = 0;
      R.grid = phase16(R.grid + dt * R.gridBpm / 60);
      R.lastTick = now;

      // ---- 2. tempo : en rôle explicite, le maître principal donne le tempo ; les esclaves suivent.
      // En mode automatique (anciens bancs), la modification la plus récente gagne, chacun la relaie.
      const ancienBpm = R.gridBpm;
      let maxTN = R.tempo.n, bestT = { n: R.tempo.n, by: R.tempo.by, bpm: R.tempo.bpm };
      for (const q of peers) {
        if (q.tn > maxTN) maxTN = q.tn;
        if (newer(q.tn, q.tb, bestT.n, bestT.by)) bestT = { n: q.tn, by: q.tb, bpm: q.tv };
      }
      const bpmHere = +TB.S.bpm;
      // [SYNCHRO · TEMPO DU MAÎTRE] en rôle explicite, seul le maître impose le tempo. Le verrou
      // du moteur (TB.sync.tempoMaitre) empêche qu'un song/pattern chargé ailleurs (90 BPM) ne
      // fasse sauter la grille, même une fraction de seconde : le chargement garde le BPM du maître.
      const poserTempo = (b) => {
        try {
          if (TB.sync && typeof TB.sync.tempoMaitre === 'function') TB.sync.tempoMaitre(b);
          else if (b > 0 && Math.abs(+TB.S.bpm - b) > 0.004) TB.setBpm(b);
        } catch (e) { L.err = errText(e); }
      };
      if (role === 'auto') {
        poserTempo(0);
        if (Math.abs(bpmHere - R.tempo.bpm) > 0.004) {
          // changement fait ici (molette, tap, MIDI…) : nouveau numéro, prioritaire sur ce qu'on connaît
          R.tempo = { n: maxTN + 1, by: R.id, bpm: bpmHere };
        } else if (newer(bestT.n, bestT.by, R.tempo.n, R.tempo.by)) {
          R.tempo = bestT;
        }
      } else if (estMaitre) {
        poserTempo(0);
        // Le maître donne le tempo et n'écoute pas les modifications des autres appareils.
        if (R.tempo.by !== R.id || Math.abs(bpmHere - R.tempo.bpm) > 0.004) R.tempo = { n: maxTN + 1, by: R.id, bpm: bpmHere };
      } else if (maitrePair) {
        // L'esclave suit le maître principal (y compris un MAÎTRE en conflit qui perd l'élection).
        const tv = +maitrePair.tv;
        if (Number.isFinite(tv) && tv >= 20 && tv <= 420) {
          R.tempo = { n: Math.max(R.tempo.n, maitrePair.tn), by: maitrePair.id, bpm: tv };
          poserTempo(tv);
        }
      } else {
        poserTempo(0);
        // Esclave sans maître : son tempo reste local et ne s'impose pas aux autres.
        if (Math.abs(bpmHere - R.tempo.bpm) > 0.004) R.tempo = { n: maxTN + 1, by: R.id, bpm: bpmHere };
      }
      if (role === 'auto' && Math.abs(+TB.S.bpm - R.tempo.bpm) > 0.004) {
        try { TB.setBpm(R.tempo.bpm); } catch (e) { L.err = errText(e); }
      }
      R.gridBpm = R.tempo.bpm;
      // Un changement de tempo déplace la formule du beat() du transport (l'ancre est
      // recalculée avec la nouvelle durée du pas). La référence ne doit pas « corriger »
      // ce saut en décalant tout le monde pendant une demi-seconde : sa grille épouse
      // simplement la nouvelle phase réelle du transport, que tous les suiveurs visent.
      const changeTempo = Math.abs(R.tempo.bpm - ancienBpm) > 0.004;

      // ---- 3. lecture / arrêt : en rôle explicite, le MAÎTRE commande TOUJOURS le départ et
      // l'arrêt, l'ESCLAVE suit. SYNC START/STOP ne reste qu'un verrou du mode automatique
      // historique (bancs d'essai sans ST.syncRole) : le rôle ne doit jamais en dépendre.
      const playingNow = !!TB.playing;
      const aDemarre = playingNow && !R.lastPlaying;
      const partage = role === 'auto' ? !!R.startStop : true;
      const peutAutoriser = role === 'auto' ? partage : estMaitre;
      if (playingNow !== R.lastPlaying) {
        R.lastPlaying = playingNow;
        if (partage && peutAutoriser) {
          if (R.appliedTo !== null && playingNow === R.appliedTo) {
            R.appliedTo = null;   // c'est la fin de l'ordre reçu : surtout ne pas le réémettre
          } else {
            let maxPN = R.play.n;
            for (const q of peers) if (q.ss && q.pn > maxPN) maxPN = q.pn;
            R.play = { n: maxPN + 1, by: R.id, playing: playingNow };
            R.appliedTo = null;
          }
        }
      }
      if (partage) {
        if (role !== 'auto' && estMaitre) {
          // maître effectif : sa lecture/arrêt est la référence et il n'obéit à personne
          R.play = { n: R.play.n, by: R.id, playing: playingNow };
          R.appliedTo = null; R.lastPlaying = playingNow;
        } else if (role !== 'auto' && maitrePair && maitrePair.ss) {
          // esclave : suit le maître principal quand celui-ci partage lecture/arrêt
          const bestP = { n: maitrePair.pn, by: maitrePair.pb, playing: !!maitrePair.pv };
          R.play = bestP;
          if (bestP.playing !== playingNow) {
            const t = performance.now();
            if (R.appliedTo !== bestP.playing || t - R.appliedAt > 2000) {
              R.appliedTo = bestP.playing; R.appliedAt = t;
              // Ordre du maître : passe par transportDistant, que le verrou local de l'esclave n'ignore pas.
              try {
                if (typeof CTRL.transportDistant === 'function') CTRL.transportDistant(bestP.playing);
                else CTRL.fire(bestP.playing ? 'play' : 'stop');
              } catch (e) { L.err = errText(e); }
            }
          } else { R.appliedTo = null; R.lastPlaying = playingNow; }
        } else if (role !== 'auto') {
          // esclave sans maître (ou maître qui ne partage pas lecture/arrêt) : transport local
          R.play = { n: R.play.n, by: R.id, playing: playingNow };
          R.appliedTo = null; R.lastPlaying = playingNow;
        } else {
          let bestP = { n: R.play.n, by: R.play.by, playing: !!R.play.playing };
          for (const q of peers) {
            if (q.ss && newer(q.pn, q.pb, bestP.n, bestP.by)) bestP = { n: q.pn, by: q.pb, playing: !!q.pv };
          }
          R.play = bestP;
          if (bestP.playing !== playingNow) {
            const t = performance.now();
            if (R.appliedTo !== bestP.playing || t - R.appliedAt > 2000) {
              R.appliedTo = bestP.playing; R.appliedAt = t;
              try { CTRL.fire(bestP.playing ? 'play' : 'stop'); } catch (e) { L.err = errText(e); }
            }
          } else { R.appliedTo = null; R.lastPlaying = playingNow; }
        }
      } else { R.appliedTo = null; R.lastPlaying = playingNow; }

      // ---- 4. référence de phase : en rôle explicite, c'est le maître principal qui donne la grille.
      // En mode automatique (anciens bancs), on garde l'élection historique (plus petite référence jouante).
      const joue = !!TB.playing;
      let ref = '';
      if (role === 'auto') {
        const joueurs = new Set();
        if (joue) joueurs.add(R.id);
        for (const q of peers) if (q.pl === 1) joueurs.add(q.id);
        const claims = [];
        if (joue && joueurs.has(R.leader)) claims.push(R.leader);
        for (const q of peers) if (q.pl === 1 && typeof q.rf === 'string' && joueurs.has(q.rf)) claims.push(q.rf);
        if (claims.length) { claims.sort(); ref = claims[0]; }
        else if (joue) ref = R.id;
      } else if (estMaitre) {
        ref = joue ? R.id : '';
      } else if (maitrePair && maitrePair.pl === 1) {
        ref = maitrePair.id;
      }
      const ancienRef = R.leader, refChange = ref !== ancienRef;
      R.leader = ref;
      const bAuDepart = beatAudible(now);
      // La référence devient ce iPad : sa grille est SA position réelle (début de lecture :
      // la grille repart donc de zéro avec le transport, au lieu de poursuivre une horloge libre).
      if (ref === R.id && joue && bAuDepart != null && (refChange || aDemarre || changeTempo)) R.grid = phase16(bAuDepart);

      let src = null;
      if (ref && ref !== R.id) for (const q of peers) if (q.id === ref) src = q;

      // ---- 5. publier notre dernier état (le receveur remplace par le plus récent) ----
      // `ts` date CET état sur notre horloge performance.now(). `ack` renvoie à chaque pair
      // la date de son dernier message et l'instant où nous l'avons reçu : deux messages
      // suffisent ainsi à mesurer RTT et décalage d'horloge dans les deux sens.
      const ack = [];
      for (const id of Object.keys(R.recus)) ack.push({ i: id, s: R.recus[id].s, r: R.recus[id].t });
      if (ack.length > 32) ack.length = 32;
      const message = {
        tw: horlogeMurale(now), ts: now, ack, pl: joue ? 1 : 0, rf: ref, mr: role === 'master' ? 1 : 0,
        tn: R.tempo.n, tb: R.tempo.by, tv: R.tempo.bpm,
        gp: R.grid, q: L.quantum, ss: partage ? 1 : 0,
        pn: partage ? R.play.n : 0, pb: partage ? R.play.by : '', pv: partage && R.play.playing ? 1 : 0,
      };
      R.envois.push(now);
      if (R.envois.length > 240) R.envois.shift();
      try { await p.localLinkSend({ m: JSON.stringify(message) }); } catch (e) { L.err = errText(e); }
      if (g !== generation || !L.on) return;
      const tNow = performance.now();
      const dt2 = (tNow - now) / 1000;
      if (dt2 > 0) { R.grid = phase16(R.grid + dt2 * R.gridBpm / 60); R.lastTick = tNow; }

      // ---- 6. grille de la référence à l'instant EXACT de la comparaison ci-dessous.
      // tNow est pris APRÈS l'await de localLinkSend : l'ancien code comparait une cible
      // datée d'avant l'appel au pont (plusieurs ms) à un beat mesuré après. Avec les
      // pairs v8, (tNow + décalage d'horloge − src.ts) donne le temps réel écoulé depuis
      // la date du message de référence, RTT et latence de réception comprises.
      let targetGrid = R.grid, rttRef = null, clockRef = null, phaseRef = null;
      if (ref && ref !== R.id && src) {
        const h = R.horloges[ref];
        let ecouleMs;
        if (h && Number.isFinite(h.offset) && Number.isFinite(Number(src.ts))) {
          ecouleMs = (tNow + h.offset) - Number(src.ts);
          rttRef = h.rtt; clockRef = h.offset;
        } else {
          // Pair d'une version antérieure (pas de ts/ack) : ancien modèle, amélioré du
          // trajet JS/natif mesuré pendant ce tick.
          ecouleMs = Number(src._ageMs) + demiPont + (tNow - now) + LATENCE_LINK_MS;
        }
        ecouleMs = Math.max(0, Math.min(1500, ecouleMs));
        targetGrid = phase16(src.gp + ecouleMs * R.gridBpm / 60000);
      }

      // ---- 7. verrou de phase : pendant la pré-lecture on rattrape d'un coup (aucun son
      // encore émis) ; une fois audible, seules de petites corrections bornées sont permises.
      const b = beatAudible(tNow);
      if (ref && TB.playing && b != null) {
        const q = L.quantum || 4, beatSec = 60 / R.gridBpm;
        const diff = wrap(targetGrid + offsetMsActif() / 1000 / beatSec - (b % q), q);
        phaseRef = diff * beatSec * 1000;
        if (Math.abs(diff) >= 0.002) {
          if (b < 0) {
            let ds = -diff * beatSec;   // secondes : positif = retarder le départ
            const avanceMax = Math.max(0, -b * beatSec);
            if (ds < 0) ds = -Math.min(-ds, avanceMax);
            ds = Math.max(-avanceMax, Math.min(0.12, ds));
            if (Math.abs(ds) > 0.0003) TB.transport.shift(ds);
          } else {
            const shift = Math.max(-0.0035, Math.min(0.0035, -diff * beatSec * 0.5));
            TB.transport.shift(shift);
          }
        }
      }
      R.phaseErrorMs = phaseRef;

      // ---- 8. état affiché (même forme que l'ancien état LinkKit) ----
      L.st = { active: true, enabled: true, connected: peers.length > 0, peers: peers.length,
        tempo: R.tempo.bpm, phase: R.grid % q0(L.quantum), playing: partage ? R.play.playing : !!(b != null && TB.playing),
        startStop: partage, quantum: L.quantum, hostMs: now, leader: ref, running: R.running,
        error: R.error, local: true, rttMs: rttRef, clockMs: clockRef,
        diag: R.diag, phaseErrorMs: R.phaseErrorMs,
        role: role === 'auto' ? '' : role, master: estMaitre, masterId: principal ? principal.id : '', conflit: conflitMaitre };
      L.err = R.error || '';
      TB.sync.set('link', peers.length > 0);
    } catch (e) {
      L.err = errText(e);
      TB.sync.set('link', false);
    } finally { L.busy = false; }
  }
  function q0(q) { return q || 4; }

  // 33 ms quand LINK TAMBOUR est allumé (calage fin), 0,7 s éteint (seulement l'interrupteur)
  function start() {
    if (boucle) return;
    const pas = async () => { await tick(); boucle = setTimeout(pas, (L.on && R.running) ? 33 : 700); };
    boucle = setTimeout(pas, 0);
  }

  async function activate() {
    if (kitDispo()) return kitActivate();
    const p = P(); if (!p || !p.localLinkStart) { if (!L.st) L.st = null; return false; }
    if (modeActif() !== 'link') {
      if (L.on || R.running) return setEnabled(false);
      L.on = false; TB.sync.set('link', false); return true;
    }
    if (L.on || R.running) { start(); return true; }
    return setEnabled(true);
  }

  // [LINK] ON/OFF : démarre ou arrête le transport Bonjour/UDP local.
  async function setEnabled(on) {
    if (kitDispo()) return kitSetEnabled(on);
    on = !!on;
    if (on && modeActif() !== 'link') return false;
    const p = P(); if (!p || !p.localLinkStart || !p.localLinkStop) { L.err = 'LINK TAMBOUR N’EXISTE QUE DANS L’APP iPAD'; return false; }
    if (on === L.on && on === R.running) return true;
    const g = ++generation;
    L.err = ''; L.on = false; R.running = false;
    TB.sync.set('link', false);
    try {
      if (on) {
        const r = await p.localLinkStart();
        if (g !== generation) return false;
        L.on = true; resetSession(r && typeof r.id === 'string' ? r.id : R.id);
      } else {
        R.peers = []; R.leader = ''; R.appliedTo = null; R.error = '';
        R.horloges = Object.create(null); R.recus = Object.create(null); R.envois = [];
        // [SYNCHRO · TEMPO DU MAÎTRE] LINK s'arrête : le tempo redevient local (sauf verrou MIDI actif).
        try { if (TB.sync && typeof TB.sync.tempoMaitre === 'function') TB.sync.tempoMaitre(0); } catch (e) { /* rien */ }
        await p.localLinkStop();
        if (g !== generation) return false;
        L.st = etatEteint();
      }
      keep(); start(); return true;
    } catch (e) {
      if (g === generation) { L.err = errText(e); TB.sync.set('link', false); }
      return false;
    }
  }

  // [LINK] SYNC START/STOP : lecture et arrêt partagés avec les autres iPad qui l'ont aussi activé.
  async function setStartStop(on) {
    on = !!on;
    const s = syncReg();
    startStopVoulu = on;
    if (s) s.linkStartStop = on;
    if (kitDispo()) { keep(); return kitSetStartStop(on); }
    if (R.startStop === on) return true;
    R.startStop = on; R.appliedTo = null;
    if (on) {
      let maxPN = R.play.n;
      for (const q of R.peers) if (q.ss && q.pn > maxPN) maxPN = q.pn;
      R.play = { n: maxPN + 1, by: R.id, playing: !!TB.playing };
      R.lastPlaying = !!TB.playing;
    }
    keep(); L.err = '';
    return true;
  }
  function setQuantum(q) { L.quantum = q; keep(); tick(); }
  function setOffset(ms) {
    const v = Math.max(-200, Math.min(200, Math.round(+ms || 0)));
    L.offset = v;
    const s = syncReg(); if (s) s.linkOffsetMs = v;
    keep();
  }
  async function midiNet(on) { const p = P(); if (!p) return null; try { return await p.midiNetwork(on == null ? {} : { on }); } catch (e) { return null; } }
  // [SESSIONS RÉSEAU] chaque appareil RTP-MIDI est une session distincte (le Pi : TAMBOUR-PI, chaque iPad : la sienne).
  // On les découvre par Bonjour et on se connecte explicitement à celle que l'on veut, comme le fait midimittr.
  async function netList(restart) { const p = P(); if (!p || !p.midiNetworkList) return null; try { return await p.midiNetworkList({ restart: !!restart }); } catch (e) { return null; } }
  async function netConnect(s) { const p = P(); if (!p || !p.midiNetworkConnect) return null; try { return await p.midiNetworkConnect({ name: s.name, host: s.host, port: s.port }); } catch (e) { return null; } }
  async function netDisconnect(s) { const p = P(); if (!p || !p.midiNetworkDisconnect) return null; try { return await p.midiNetworkDisconnect({ name: s.name, host: s.host, port: s.port }); } catch (e) { return null; } }
  return {
    activate, setEnabled, setStartStop, setQuantum, setOffset, midiNet, netList, netConnect, netDisconnect, tick, openSettings,
    get available() { const p = P(); return !!(p && ((p.linkEnable && p.linkState) || (p.localLinkStart && p.localLinkPoll))); },
    get kit() { return kitDispo(); },
    get moteur() { if (kitDispo() && modeActif() === 'link') return 'linkkit'; if (L.on || modeActif() === 'link') return 'repli'; return 'aucun'; },
    get on() { return kitDispo() ? K.on : L.on; }, get state() { return kitDispo() ? K.st : L.st; },
    get startStop() { return kitDispo() ? !!(K.st && K.st.startStop) : R.startStop; },
    get quantum() { return L.quantum; }, get offset() { return offsetMsActif(); }, get err() { return kitDispo() ? (K.err || (K.st && K.st.error) || '') : L.err; },
    // Appelé après la migration des réglages : retire l'ancien champ `on` devenu redondant.
    oublierAncienMode: keep,
    // diagnostic développeur : le natif fournit l'âge, les reconnexions et les rejets ; le JS fournit
    // le RTT, le décalage d'horloge et l'écart de phase mesuré sur la référence courante.
    get diag() {
      const s = (kitDispo() ? K.st : L.st) || {}, d = (s.diag && typeof s.diag === 'object') ? s.diag : {};
      return {
        pairs: s.enabled ? (s.peers | 0) : 0, ageMs: Number.isFinite(d.lastMessageAgeMs) && d.lastMessageAgeMs >= 0 ? d.lastMessageAgeMs : null,
        rttMs: Number.isFinite(s.rttMs) ? s.rttMs : null, clockMs: Number.isFinite(s.clockMs) ? s.clockMs : null,
        phaseMs: Number.isFinite(s.phaseErrorMs) ? s.phaseErrorMs : null,
        reconnections: Number(d.reconnections) || 0, rejected: Number(d.rejected) || 0,
        duplicates: Number(d.duplicates) || 0, outOfOrder: Number(d.outOfOrder) || 0
      };
    },
    // texte court pour le voyant de l'afficheur BPM : le mode actif est toujours visible.
    get badge() {
      if (modeActif() === 'link') { const s = kitDispo() ? K.st : L.st; const on = kitDispo() ? K.on : L.on; return 'LINK ' + (on && s && s.enabled ? (s.peers | 0) : 0); }
      return modeActif() === 'midi' ? 'MIDI' : 'OFF';
    }
  };
})();

// [SYNC & MIDI] gestionnaire d'autorité : LINK et EXT sont exclusifs ; SYNC OUT (out.sync) reste
// indépendant et n'est jamais coupé par un changement d'autorité. Les demandes sont sérialisées
// et une demande plus récente rend caduque une activation non commencée.
const SYNCHRO = (() => {
  let generation = 0, chaine = Promise.resolve(), initialise = false;
  const LETAT = { error: '' };
  const MIDI_INDISPONIBLE = 'MIDI INDISPONIBLE';
  let cible = { link: false, ext: false, source: '' };
  const etat = () => ST.sync || (ST.sync = (typeof syncDefaut === 'function' ? syncDefaut() : { link: false, linkStartStop: true, linkOffsetMs: 0, ext: false, extSource: '', extDelayMs: 0, repliRole: 'master' }));
  async function quiescer() {
    // Pendant l'arrêt, plus aucune autorité n'est active (un message entrant ne doit pas réarmer
    // le suivi pendant que LINK se referme, et réciproquement).
    try { TB.ext.follow(false); } catch (e) { /* moteur pas prêt */ }
    try { if (TB.sync && typeof TB.sync.tempoMaitre === 'function') TB.sync.tempoMaitre(0); } catch (e) { /* rien */ }
    try { TB.sync.set('midi', false); } catch (e) { /* rien */ }
    try { TB.sync.set('link', false); } catch (e) { /* rien */ }
    try { if (typeof MIDI !== 'undefined' && MIDI.couperSuivi) MIDI.couperSuivi(); } catch (e) { /* rien */ }
    try { await LINK.setEnabled(false); } catch (e) { /* le transport est déjà réputé arrêté */ }
  }
  // [EXT] suivre une horloge n'est possible que si MIDI est actif : l'activation de EXT active MIDI.
  async function activerMidiSync() {
    try {
      if (typeof MIDI === 'undefined' || !MIDI.setEnabled) return false;
      if (!MIDI.actif) {
        const ok = await MIDI.setEnabled(true);
        if (ok) {
          try { if (typeof STORE !== 'undefined' && STORE.ecrireTexte) STORE.ecrireTexte('tambour5.midi', 'oui'); } catch (e) { /* stockage absent */ }
        }
        return !!ok;
      }
      return true;
    } catch (e) { return false; }
  }
  async function appliquer(g) {
    LETAT.error = '';
    await quiescer();
    // Une autre demande est arrivée pendant l'arrêt : elle établira l'état final.
    if (g !== generation) return true;
    const S = etat();
    S.link = !!cible.link;
    S.ext = !S.link && !!cible.ext;
    S.extSource = String(cible.source || '');
    try { CTRL.saveUI(); } catch (e) { /* stockage indisponible */ }
    try {
      if (S.link) {
        const ok = await LINK.setEnabled(true);
        if (!ok) LETAT.error = LINK.err || 'LINK INDISPONIBLE';
      } else if (S.ext) {
        if (!(await activerMidiSync())) LETAT.error = MIDI_INDISPONIBLE;
        try { if (typeof MIDI !== 'undefined' && MIDI.rafraichirSuivi) MIDI.rafraichirSuivi(); } catch (e) { /* rien */ }
      }
      try { CTRL.emit('sync'); } catch (e) { /* rien */ }
      return !LETAT.error;
    } catch (e) {
      LETAT.error = String((e && e.message) || e || 'ERREUR DE SYNCHRO');
      return false;
    }
  }
  function lancer(g) {
    const demande = async () => {
      if (g !== generation) return true;
      const ok = await appliquer(g);
      return (g !== generation) ? true : ok;
    };
    chaine = chaine.then(demande, demande).catch((e) => {
      LETAT.error = String((e && e.message) || e);
      return false;
    });
    return chaine;
  }
  function setLink(on) {
    const g = ++generation;
    const S = etat();
    cible = { link: !!on, ext: on ? false : !!S.ext, source: S.extSource || '' };
    return lancer(g);
  }
  function setExt(on, source) {
    const g = ++generation;
    const S = etat();
    const src = source === undefined ? (S.extSource || '') : String(source || '');
    cible = { link: on ? false : !!S.link, ext: !!on, source: src };
    return lancer(g);
  }
  // Compatibilité : ancien setMode('off'|'link'|'midi'). « midi » arme EXT ; « off » coupe les deux.
  function setMode(mode) {
    if (mode === 'link') return setLink(true);
    if (mode === 'midi') return setExt(true);
    if (mode === 'off') {
      const g = ++generation;
      cible = { link: false, ext: false, source: etat().extSource || '' };
      return lancer(g);
    }
    return Promise.resolve(false);
  }
  // Repli local LINK TAMBOUR uniquement : change son rôle (LinkKit n'a pas de maître).
  async function setRole(role) {
    if (role !== 'master' && role !== 'slave') return Promise.resolve(false);
    etat().repliRole = role;
    try { CTRL.saveUI(); } catch (e) { /* stockage indisponible */ }
    try { if (etat().link && LINK.moteur === 'repli') LINK.tick(); } catch (e) { /* rien */ }
    try { CTRL.emit('sync'); } catch (e) { /* rien */ }
    return true;
  }
  function init() {
    if (initialise) return chaine;
    initialise = true;
    try { LINK.oublierAncienMode(); } catch (e) { /* rien */ }
    if (generation > 0) return chaine;
    const S = etat();
    const g = ++generation;
    cible = { link: !!S.link, ext: !S.link && !!S.ext, source: S.extSource || '' };
    return lancer(g);
  }
  return {
    setLink, setExt, setMode, setRole, init,
    get mode() { const S = etat(); return S.link ? 'link' : S.ext ? 'midi' : 'off'; },
    get link() { return !!etat().link; }, get ext() { return !!etat().ext; },
    get role() { return etat().repliRole === 'slave' ? 'slave' : 'master'; },
    get label() { const S = etat(); return S.link ? 'LINK' : S.ext ? 'EXT' : 'OFF'; },
    get error() { return LETAT.error; }
  };
})();

// reprise au démarrage : le gestionnaire applique le mode enregistré (OFF par défaut sur une installation neuve).
setTimeout(() => { if (typeof SYNCHRO !== 'undefined') SYNCHRO.init(); }, 1500);
