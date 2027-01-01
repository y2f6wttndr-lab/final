#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — LINK TAMBOUR : liaison locale entre iPad, sans entitlement multicast.
 *
 * On exécute la VRAIE interface/ui-link.js dans trois contextes VM (trois iPad) reliés par
 * un faux transport Bonjour/UDP en mémoire : découverte des pairs, tempo bidirectionnel,
 * SYNC START/STOP et calage de phase sont ainsi vérifiés sans matériel.
 *
 * Usage : node outils/tester-link-tambour.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const sourceLink = lire('interface/ui-link.js');
const swift = lire('plugins/tambour-natif/ios/Sources/TambourNatifPlugin/TambourLinkLocal.swift');
const plugin = lire('plugins/tambour-natif/ios/Sources/TambourNatifPlugin/TambourNatifPlugin.swift');
const build = lire('scripts/build-ipa.sh');
const reglages = lire('interface/ui-reglages.js');

// ---- garde-fous : Ableton Link (LinkKit) d'abord, LINK TAMBOUR local en repli ----
assert.ok(sourceLink.includes('linkEnable') && sourceLink.includes('linkState')
  && sourceLink.includes('linkSetTempo') && sourceLink.includes('linkSetPlaying')
  && sourceLink.includes('linkSetEnabled'),
  'le chemin natif Ableton Link (LinkKit) doit être utilisé');
assert.ok(sourceLink.includes('localLinkPoll') && sourceLink.includes('localLinkSend')
  && sourceLink.includes('localLinkStart'),
  'le transport local LINK TAMBOUR doit rester le repli quand LinkKit manque');
assert.ok(swift.includes('static let serviceType = "_tambour-link._udp"')
  && swift.includes('NWListener.Service') && swift.includes('NWBrowser(for: .bonjour'),
  'le module natif doit publier et découvrir le service Bonjour local');
assert.ok(plugin.includes('localLinkStart') && plugin.includes('localLinkStop')
  && plugin.includes('localLinkSend') && plugin.includes('localLinkPoll'),
  'les quatres méthodes du transport local doivent être exposées à Capacitor');
assert.ok(build.includes('"_tambour-link._udp"') && build.includes('NSBonjourServices'),
  'Info.plist doit déclarer le type Bonjour _tambour-link._udp');
assert.ok(reglages.includes('Ableton Link') && reglages.includes('LINK :'),
  'la page SYNCHRO doit annoncer Ableton Link (LinkKit)');
assert.ok(build.includes('com.apple.developer.networking.multicast'),
  'le build doit inscrire l’entitlement multicast dans l’app');

// ---- trois iPad simulés ----
const clock = { now: 1000 };
const devices = [];
let LATENCE = 0;   // latence réseau aller simple, en ms
let GIGUE = 0;     // gigue réseau maximale (± ms)
let PONT = 0;      // aller-retour d'un appel JS ↔ natif Capacitor, en ms
let graine = 0x5eed1234;
const alea = () => { graine = (graine * 1664525 + 1013904223) >>> 0; return graine / 4294967296; };
// Le temps avance pour TOUS les appareils, y compris pendant les await du pont.
function avancerTout(ms) {
  if (!(ms > 0)) return;
  clock.now += ms;
  for (const d of devices) if (d.box.playing) d.box.beat += ms / 1000 * d.box.bpm / 60;
}

function creerIPad(id, { bpm = 120, playing = false, beat = 0, horloge = 0, role = '' } = {}) {
  const d = { id, on: false, inbox: new Map(), pending: [], storage: new Map(), bpm, playing, beat,
    nbPlay: 0, nbStop: 0, syncLink: false, depart: Date.now() };
  const box = { bpm, playing, beat };
  const store = {
    lireTexte: (k) => (d.storage.has(k) ? d.storage.get(k) : null),
    ecrireTexte: (k, v) => { d.storage.set(k, String(v)); },
  };
  const TB = {
    S: box,
    get playing() { return box.playing; },
    setBpm(v) { box.bpm = Math.max(20, Math.min(420, +v || 0)); },
    transport: {
      beat: () => (box.playing ? box.beat : null),
      beatAudible: () => (box.playing ? box.beat : null),
      shift: (dt) => { box.beat -= dt * box.bpm / 60; },
    },
    sync: { set: (nom, on) => { if (nom === 'link') d.syncLink = !!on; },
      // [SYNCHRO · TEMPO DU MAÎTRE] le moteur verrouille le tempo sur un esclave (TB.sync.tempoMaitre).
      tempoMaitre: (b) => { b = b > 0 ? +b : 0; d.verrou = b; if (b) box.bpm = b; } },
  };
  const CTRL = {
    fire(action) {
      if (action === 'play') { d.nbPlay++; d.pressPlay(); }
      else if (action === 'stop') { d.nbStop++; box.playing = false; }
    },
  };
  const natif = {
    localLinkStart: async () => { d.on = true; return { id }; },
    localLinkStop: async () => {
      d.on = false;
      for (const other of devices) {
        other.inbox.delete(id);
        other.pending = other.pending.filter((r) => r.from !== id);
      }
      d.inbox.clear();
      d.pending.length = 0;
      return { ok: true };
    },
    localLinkSend: async ({ m }) => {
      if (!d.on) return;
      const message = JSON.parse(m); message.id = id; message.v = 1;
      // Le pont JS → natif prend du temps : la moitié avant l'envoi réel, la moitié au
      // retour. Les dates performance.now() du message sont prises AVANT cet appel.
      if (PONT) avancerTout(PONT / 2);
      for (const other of devices) if (other !== d && other.on) {
        const delai = Math.max(0, LATENCE + (GIGUE ? (alea() * 2 - 1) * GIGUE : 0));
        other.pending.push({ from: id, message: JSON.parse(JSON.stringify(message)), at: clock.now + delai });
      }
      if (PONT) avancerTout(PONT / 2);
    },
    localLinkPoll: async () => {
      if (!d.on) return { id, running: false, error: '', peers: [] };
      if (PONT) avancerTout(PONT / 2);
      // Instantané natif : c'est SEULEMENT maintenant que `_ageMs` est calculé. Le
      // retour vers JS prend l'autre moitié du pont, après ce snapshot.
      for (let i = 0; i < d.pending.length;) {
        const rec = d.pending[i];
        if (rec.at <= clock.now) { d.inbox.set(rec.from, { message: rec.message, at: rec.at }); d.pending.splice(i, 1); }
        else i++;
      }
      const peers = [];
      for (const [pid, rec] of d.inbox) {
        if (rec.at > clock.now) continue;
        const age = clock.now - rec.at;
        if (age > 2000) { d.inbox.delete(pid); continue; }
        peers.push(Object.assign({}, rec.message, { _ageMs: age }));
      }
      if (PONT) avancerTout(PONT / 2);
      return { id, running: true, error: '', peers };
    },
  };
  const window = { Capacitor: { Plugins: { TambourNatif: natif } } };
  // horloge : décalage de l'heure murale de cet iPad (timeOrigin), en ms.
  const bac = { window, STORE: store, TB, CTRL, performance: { timeOrigin: 1700000000000 - 1000 + horloge, now: () => clock.now },
    setTimeout: () => 1, clearTimeout: () => {}, console };
  if (role) bac.ST = { syncMode: 'link', syncRole: role };
  vm.createContext(bac);
  vm.runInContext(`${sourceLink}\n;globalThis.LINK = LINK;`, bac, { filename: 'ui-link.js' });
  Object.assign(d, { box, state: box, LINK: bac.LINK, TB, natif });
  // TB.play() arme le transport pour ctx.currentTime + 0,08 s : avant le premier son,
  // le temps de transport est négatif (pré-lecture). Le simulateur reproduit ce pré-roll.
  d.pressPlay = () => { box.playing = true; box.beat = -0.08 * box.bpm / 60; };
  devices.push(d);
  return d;
}

async function tourner(ms = 33, n = 1) {
  for (let i = 0; i < n; i++) {
    avancerTout(ms);
    for (const d of devices) await d.LINK.tick();
  }
}
const pairs = (d) => d.LINK.state ? d.LINK.state.peers : -1;
const phase = (d) => ((d.box.beat % 4) + 4) % 4;

(async () => {
  // 1. Les trois iPad se découvrent ; le tempo de la dernière modification converge partout.
  const A = creerIPad('11111111-aaaa-4000-8000-000000000001', { bpm: 120 });
  const B = creerIPad('22222222-bbbb-4000-8000-000000000002', { bpm: 90 });
  const C = creerIPad('33333333-cccc-4000-8000-000000000003', { bpm: 140 });
  await Promise.all(devices.map((d) => d.LINK.activate()));
  assert.strictEqual(A.LINK.available, true, 'le transport local doit être disponible');
  assert.strictEqual(A.LINK.on, true, 'LINK TAMBOUR démarre allumé');
  await tourner(33, 4);
  for (const d of [A, B, C]) {
    assert.strictEqual(pairs(d), 2, `${d.id.slice(0, 4)} doit voir les deux autres iPad`);
    assert.strictEqual(d.LINK.state.enabled, true);
    assert.strictEqual(d.syncLink, true, 'TB.sync doit basculer sur LINK dès qu’un pair répond');
    assert.ok(Math.abs(d.box.bpm - 140) < 0.01, 'le tempo converge vers le dernier événement (140 BPM)');
  }
  assert.strictEqual(A.LINK.badge, 'LINK 2');

  // Un changement de tempo sur un SUIVANT (pas le meneur de phase) part vers tous.
  B.TB.setBpm(123);       // geste local simulé : TB.S.bpm change avant le tick
  await tourner(33, 6);
  for (const d of [A, B, C]) assert.ok(Math.abs(d.box.bpm - 123) < 0.01,
    'le tempo changé sur n’importe quel iPad doit se propager');

  // 2. SYNC START/STOP : ▶ sur B lance les trois, ■ sur A arrête les trois.
  for (const d of [A, B, C]) await d.LINK.setStartStop(true);
  assert.strictEqual(JSON.parse(A.storage.get('tambour5.link')).ss, true,
    'le réglage START/STOP est enregistré dans STORE');
  await tourner(33, 2);
  B.pressPlay();                          // B appuie sur ▶
  await tourner(33, 4);
  for (const d of [A, B, C]) assert.strictEqual(d.box.playing, true, 'le ▶ d’un iPad doit lancer tous les autres');
  assert.ok(C.nbPlay >= 1 && A.nbPlay >= 1, 'les suiveurs reçoivent l’ordre de lecture');
  // À la fin de la pré-lecture (80 ms), les trois transports doivent déjà être sur le même temps.
  for (const d of [A, C]) {
    const ecart = Math.abs((((phase(d) - phase(B) + 6) % 4) - 2));
    assert.ok(ecart < 0.01, `départ calé immédiatement (écart ${ecart.toFixed(3)} temps)`);
  }
  for (const d of [A, B, C]) assert.ok(Math.abs(d.box.bpm - 123) < 0.01, 'le tempo reste 123 BPM au départ');
  A.box.playing = false;                 // A appuie sur ■
  await tourner(33, 5);
  for (const d of [A, B, C]) assert.strictEqual(d.box.playing, false, 'le ■ d’un iPad doit arrêter les autres');
  assert.ok(B.nbStop >= 1 && C.nbStop >= 1, 'les suiveurs reçoivent l’ordre d’arrêt');
  await tourner(33, 2);
  assert.ok(Math.abs(A.box.bpm - 123) < 0.01, 'la synchro lecture/arrêt ne touche pas au tempo');

  // 3. Phase : trois iPad qui jouent déjà, désalignés, doivent se caler sur la même grille.
  for (const d of [A, B, C]) await d.LINK.setEnabled(false);
  assert.strictEqual(A.LINK.state.enabled, false);
  assert.strictEqual(A.syncLink, false, 'LINK éteint rend la main à TAMBOUR');
  for (const d of [A, B, C]) d.inbox.clear();
  const D1 = creerIPad('aaaaaaaa-1111-4000-8000-000000000001', { bpm: 120, playing: true, beat: 0 });
  const D2 = creerIPad('bbbbbbbb-2222-4000-8000-000000000002', { bpm: 120, playing: true, beat: 3.7 });
  const D3 = creerIPad('cccccccc-3333-4000-8000-000000000003', { bpm: 120, playing: true, beat: 10.2 });
  await Promise.all([D1.LINK.activate(), D2.LINK.activate(), D3.LINK.activate()]);
  await tourner(33, 5);
  const depart = [phase(D1), phase(D2), phase(D3)];
  assert.ok(Math.abs(depart[0] - depart[1]) > 0.2 || Math.abs(depart[1] - depart[2]) > 0.2,
    'le scénario de phase part bien de positions différentes');
  await tourner(33, 1400);
  const arrivee = [phase(D1), phase(D2), phase(D3)];
  const ecart = Math.max(Math.abs(((arrivee[0] - arrivee[1] + 6) % 4) - 2),
    Math.abs(((arrivee[0] - arrivee[2] + 6) % 4) - 2));
  assert.ok(ecart < 0.06, `les phases doivent se rejoindre (écart final ${ecart.toFixed(3)} temps)`);
  for (const d of [D1, D2, D3]) assert.ok(Math.abs(d.box.bpm - 120) < 0.01, 'le tempo reste stable pendant le calage');

  // 4. Éteindre un iPad retire ses pairs ; les deux autres continuent de se voir.
  await D1.LINK.setEnabled(false);
  await tourner(33, 60);
  assert.strictEqual(D1.LINK.state.enabled, false);
  assert.strictEqual(pairs(D1), 0);
  assert.strictEqual(pairs(D2), 1, 'D2 ne voit plus que D3');
  assert.strictEqual(pairs(D3), 1, 'D3 ne voit plus que D2');
  const apresDepart = Math.abs(phase(D2) - phase(D3));
  assert.ok(apresDepart < 0.06, 'quand le meneur part, les deux suivants restent calés sans saut');
  await D3.LINK.setEnabled(false);
  await tourner(33, 2);
  assert.strictEqual(pairs(D2), 0, 'sans aucun pair, le tempo redevient local');

  // 5. Horloges murales désynchronisées (mesuré ~55 ms entre deux iPad réels) : la phase
  // ne doit plus dépendre de performance.timeOrigin. L'âge _ageMs est une horloge locale.
  await D2.LINK.setEnabled(false);
  devices.length = 0; clock.now = 1000;
  const E1 = creerIPad('dddddddd-1111-4000-8000-000000000001', { bpm: 142, horloge: 0 });
  const E2 = creerIPad('eeeeeeee-2222-4000-8000-000000000002', { bpm: 142, horloge: 25 });
  const E3 = creerIPad('ffffffff-3333-4000-8000-000000000003', { bpm: 142, horloge: -30 });
  await Promise.all(devices.map((d) => d.LINK.activate()));
  await tourner(33, 4);
  await Promise.all(devices.map((d) => d.LINK.setStartStop(true)));
  await tourner(33, 2);
  E1.pressPlay();
  await tourner(33, 4);
  await tourner(33, 150);
  const ecartMs = (x, y) => {
    let d = (phase(x) - phase(y)) % 4; if (d > 2) d -= 4; if (d < -2) d += 4;
    return Math.abs(d) * 60000 / 142;
  };
  const derive = ecartMs(E2, E1), derive2 = ecartMs(E3, E1);
  assert.ok(derive < 10 && derive2 < 10,
    `horloges murales décalées : la phase doit rester calée (écarts ${derive.toFixed(1)} / ${derive2.toFixed(1)} ms)`);
  assert.strictEqual(E2.LINK.state.leader, E1.id, 'la référence reste l’initiateur malgré les horloges');
  await Promise.all(devices.map((d) => d.LINK.setEnabled(false)));

  // 6. Latence Wi-Fi et pont Capacitor réels. L'ancien verrou supposait 3 ms fixes et
  // comparait une cible datée d'AVANT le await localLinkSend : à 20 ms de réseau il
  // restait 17 ms d'écart permanent, à 40 ms 37 ms, à 70 ms 67 ms. L'échange RTT doit
  // maintenant mesurer le délai au lieu de le supposer, avec ou sans gigue.
  const casLatence = [
    { lat: 20, gigue: 0, pont: 0 },
    { lat: 40, gigue: 0, pont: 0 },
    { lat: 0, gigue: 0, pont: 12 },
    { lat: 20, gigue: 8, pont: 8 },
    { lat: 70, gigue: 10, pont: 4 },
  ];
  for (const c of casLatence) {
    for (const d of devices) await d.LINK.setEnabled(false);
    devices.length = 0; clock.now = 1000; graine = 0x12345678;
    LATENCE = c.lat; GIGUE = c.gigue; PONT = c.pont;
    const F1 = creerIPad('f1f1f1f1-1111-4000-8000-000000000001', { bpm: 142, horloge: 0 });
    const F2 = creerIPad('f2f2f2f2-2222-4000-8000-000000000002', { bpm: 142, horloge: 37 });
    await Promise.all(devices.map((d) => d.LINK.activate()));
    await tourner(33, 8);   // laisser plusieurs échanges RTT avant le départ
    await Promise.all(devices.map((d) => d.LINK.setStartStop(true)));
    await tourner(33, 2);
    F1.pressPlay();
    await tourner(33, 90);
    const e = ecartMs(F2, F1);
    const rtt = F2.LINK.state.rttMs;
    assert.ok(e < 3.5, `latence ${c.lat} ms, gigue ${c.gigue} ms, pont ${c.pont} ms : écart final ${e.toFixed(1)} ms (attendu < 3,5 ms)`);
    assert.ok(Number.isFinite(rtt) && rtt >= c.lat && rtt <= 2 * (c.lat + c.gigue) + c.pont + 25,
      `RTT mesuré par LINK (${rtt}) incohérent avec latence ${c.lat}, gigue ${c.gigue}, pont ${c.pont}`);
  }
  for (const d of devices) await d.LINK.setEnabled(false);
  LATENCE = 0; GIGUE = 0; PONT = 0;

  // 7. Rôles explicites : le MAÎTRE donne le tempo et la lecture, l'ESCLAVE suit.
  devices.length = 0; clock.now = 1000;
  const M1 = creerIPad('00000000-1111-4000-8000-000000000001', { bpm: 120, role: 'master' });
  const S1 = creerIPad('00000000-2222-4000-8000-000000000002', { bpm: 90, role: 'slave' });
  await Promise.all([M1.LINK.activate(), S1.LINK.activate()]);
  await tourner(33, 6);
  assert.ok(Math.abs(S1.box.bpm - 120) < 0.01, 'l’esclave reçoit le tempo du maître');
  assert.ok(Math.abs(M1.box.bpm - 120) < 0.01, 'le maître garde son tempo');
  assert.strictEqual(M1.LINK.state.master, true, 'le maître est effectif');
  assert.strictEqual(S1.LINK.state.master, false, 'l’esclave n’est pas maître');
  assert.strictEqual(S1.LINK.state.masterId, M1.id, 'l’esclave identifie le maître');
  assert.strictEqual(S1.verrou, 120, 'le moteur de l’esclave verrouille le tempo du maître (un chargement ne l’emporte pas)');
  assert.strictEqual(M1.verrou, 0, 'le maître garde son tempo libre');
  S1.TB.setBpm(140);
  await tourner(33, 6);
  assert.ok(Math.abs(S1.box.bpm - 120) < 0.01, 'un changement local d’esclave est ramené au tempo du maître');
  assert.ok(Math.abs(M1.box.bpm - 120) < 0.01, 'le maître n’est pas influencé par l’esclave');
  M1.TB.setBpm(130);
  await tourner(33, 6);
  assert.ok(Math.abs(S1.box.bpm - 130) < 0.01, 'le changement du maître part vers l’esclave');
  assert.strictEqual(S1.verrou, 130, 'le verrou de l’esclave suit le tempo du maître');

  // 8. Lecture/arrêt : le RÔLE suffit, sans SYNC START/STOP. Le maître commande, l'esclave ne décide pas.
  M1.pressPlay();
  await tourner(33, 5);
  assert.strictEqual(S1.box.playing, true, 'le RÔLE MAÎTRE/ESCLAVE suffit : l’esclave suit la lecture du maître');
  assert.ok(S1.nbPlay >= 1, 'l’ordre de lecture est reçu par l’esclave');
  assert.strictEqual(S1.LINK.state.startStop, true, 'la lecture partagée est active en rôle explicite même sans SYNC START/STOP');
  S1.box.playing = false;
  await tourner(33, 4);
  assert.strictEqual(S1.box.playing, true, 'un esclave ne peut pas s’arrêter seul : le maître le maintient en lecture');
  M1.box.playing = false;
  await tourner(33, 5);
  assert.strictEqual(S1.box.playing, false, 'l’arrêt du maître arrête l’esclave');
  S1.pressPlay();
  await tourner(33, 4);
  assert.strictEqual(S1.box.playing, false, 'un esclave ne peut pas lancer la lecture quand le maître est à l’arrêt');
  assert.strictEqual(M1.box.playing, false, 'un geste de l’esclave ne lance jamais le maître');
  M1.pressPlay();
  await tourner(33, 5);
  assert.strictEqual(S1.box.playing, true, 'le maître relance l’esclave');
  // Le maître change le tempo pendant la lecture : l'esclave suit, la phase revient au verrou sans dérive.
  M1.TB.setBpm(128);
  await tourner(33, 40);
  assert.ok(Math.abs(S1.box.bpm - 128) < 0.01, 'le tempo du maître, changé en lecture, part vers l’esclave');
  for (let i = 0; i < 120; i++) {
    avancerTout(33);
    // l'esclave subit aussi un geste local de tempo : il doit être ramené au maître sans dériver la phase
    if (i === 10) S1.TB.setBpm(150);
    for (const d of devices) await d.LINK.tick();
  }
  assert.ok(Math.abs(S1.box.bpm - 128) < 0.01, 'un tempo local d’esclave ne s’impose pas à la synchro');
  assert.ok(Math.abs(M1.box.bpm - 128) < 0.01, 'le maître garde son tempo malgré l’esclave');
  const ecartPhase = Math.abs((((phase(S1) - phase(M1) + 6) % 4) - 2));
  assert.ok(ecartPhase < 0.02, `la phase reste calée après un geste de tempo sur l’esclave (écart ${ecartPhase.toFixed(3)} temps)`);

  // 9. Deux MAÎTRES : le plus petit identifiant reste maître, l'autre est signalé en conflit et suit.
  await Promise.all([M1.LINK.setEnabled(false), S1.LINK.setEnabled(false)]);
  devices.length = 0; clock.now = 1000;
  const MA = creerIPad('10000000-1111-4000-8000-000000000001', { bpm: 120, role: 'master' });
  const MB = creerIPad('20000000-2222-4000-8000-000000000002', { bpm: 150, role: 'master' });
  await Promise.all([MA.LINK.activate(), MB.LINK.activate()]);
  await tourner(33, 6);
  assert.ok(Math.abs(MB.box.bpm - 120) < 0.01, 'un second MAÎTRE suit le maître principal');
  assert.strictEqual(MA.LINK.state.conflit, false, 'le maître principal n’est pas en conflit');
  assert.strictEqual(MB.LINK.state.conflit, true, 'le second MAÎTRE est signalé en conflit');

  console.log('✓ LINK TAMBOUR : découverte Bonjour simulée, tempo, lecture/arrêt, phase sur trois iPad, horloges décalées, latence et pont mesurés, rôles maître/esclave');
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
