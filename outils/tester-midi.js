#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — façade d'entrée MIDI.
 * Charge le module dans un contexte VM avec des sources simulées, sans port réel.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function contexteMidi(avecWebMidi, modePont, ports) {
  const appels = { hit: 0, on: 0, off: 0, follow: 0, sync: 0, pulse: 0, start: 0, cont: 0, stop: 0 };
  const navigator = {};
  if (avecWebMidi) {
    navigator.requestMIDIAccess = async () => ({
      inputs: ports && ports.inputs || new Map(), outputs: ports && ports.outputs || new Map(), addEventListener() {}
    });
  }
  const TB = {
    S: {
      midi: { mode: 0, target: 1, drumCh: 10, pbr: 2, vcurve: 1, zone: 0, zb: 36 },
      kit: { v: [{ type: 'drum', root: 60 }, { type: 'fm', root: 60 }] }, bpm: 120
    },
    ctx: { currentTime: 0, resume() { return Promise.resolve(); } }, KIND: ['drum', 'fm'],
    playing: false, transport: { beat: () => null },
    hit() { appels.hit++; }, noteOn() { appels.on++; }, noteOff() { appels.off++; },
    ctl() {}, allOff() {},
    ext: {
      follow() { appels.follow++; }, pulse() { appels.pulse++; },
      start() { appels.start++; }, cont() { appels.cont++; }, stop() { appels.stop++; }
    },
    sync: { set() { appels.sync++; } }
  };
  const ST = { syncMode: 'midi', syncRole: 'slave', clockIn: 1, clockOut: 0, smcNames: {}, learnMode: false, ledMode: 'notes', autoSmc: true, smcSwap: false, smcProfile: true };
  const horloge = { t: 0 };
  const ctx = vm.createContext({
    console, performance: { now: () => horloge.t },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    requestAnimationFrame: () => 0, document: {},
    navigator, window: modePont ? { TambourMIDI: { mode: modePont } } : {},
    ST,
    UI: { toast() {}, closePop() {} }, TB,
    CTRL: { emit() {}, saveSoon() {}, record() { return 0; }, recordEnd() {}, label: (x) => x, fire() {} }
  });
  for (const f of ['interface/outils-communs.js', 'interface/etat.js', 'interface/midi.js']) {
    vm.runInContext(lire(f), ctx, { filename: f });
  }
  return { ctx, MIDI: vm.runInContext('MIDI', ctx), appels, ST, horloge, TB };
}

const dispo = contexteMidi(true, 'natif');
assert.strictEqual(dispo.MIDI.disponible, true);
assert.strictEqual(dispo.MIDI.source, 'natif');
const vus = [];
const desabonner = dispo.MIDI.onNote((e) => vus.push(e));
dispo.MIDI.test.perform({ type: 'note', on: true, pk: 'essai', ch: 1, num: 64, val: 0.8, tg: 1 });
dispo.MIDI.test.perform({ type: 'note', on: false, pk: 'essai', ch: 1, num: 64, val: 0, tg: 1 });
assert.strictEqual(dispo.appels.on, 1);
assert.strictEqual(dispo.appels.off, 1);
assert.strictEqual(vus.length, 2, 'onNote doit recevoir le note-on et le note-off');
assert.strictEqual(vus[0].on, true);
assert.strictEqual(vus[0].piste, 1);
assert.strictEqual(vus[0].note, 64);
assert.strictEqual(vus[0].vel, 0.8);
assert.strictEqual(vus[1].on, false);
desabonner();
dispo.MIDI.test.perform({ type: 'note', on: true, pk: 'essai', ch: 1, num: 65, val: 0.8, tg: 1 });
assert.strictEqual(vus.length, 2, 'un abonné désinscrit ne doit plus recevoir de note');

const sans = contexteMidi(false, null);
assert.strictEqual(sans.MIDI.disponible, false);
assert.strictEqual(sans.MIDI.source, 'aucun');

/* Le suivi d'horloge est testé plus bas, après activation réelle de MIDI. */

/* moniteur : rien n'est formaté ni empilé tant qu'il est fermé */
assert.strictEqual(dispo.MIDI.monRev, 0);
dispo.MIDI.test.log('p', 1, 0xB0, 7, 100);
assert.strictEqual(dispo.MIDI.monRev, 0);
dispo.MIDI.setMonitor(true);
dispo.MIDI.test.log('p', 1, 0xB0, 7, 100);
assert.strictEqual(dispo.MIDI.monRev, 1);
dispo.MIDI.setMonitor(false);
dispo.MIDI.test.log('p', 1, 0xB0, 7, 100);
assert.strictEqual(dispo.MIDI.monRev, 1);

/* les consommateurs UI ne testent plus Web MIDI directement */
function walk(dir, liste = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, liste);
    else if (e.name.endsWith('.js')) liste.push(p);
  }
  return liste;
}
const midiDirect = walk(path.join(ROOT, 'interface'))
  .filter((f) => path.relative(ROOT, f) !== path.join('interface', 'midi.js'))
  .filter((f) => /navigator\.requestMIDIAccess/.test(fs.readFileSync(f, 'utf8')));
assert.deepStrictEqual(midiDirect, [], 'un consommateur inspecte encore navigator.requestMIDIAccess');

/* La page RÉGLAGES › MIDI expose la liste et les deux témoins par appareil (données rxDernier/txDernier). */
const pageMidi = lire('interface/ui-reglages.js'), cssMidi = lire('interface/style.css');
for (const attendu of ["class: 'midi-appareils'", "class: 'midi-appareil'", "'APPAREIL CONNECTÉ'", "'MESSAGES REÇUS'", "'MESSAGES ENVOYÉS'", 'd.rxDernier', 'd.txDernier', 'd.rxN', 'd.txN']) {
  assert.ok(pageMidi.includes(attendu), 'page RÉGLAGES › MIDI : ' + attendu + ' manquant');
}
for (const attendu of ['.midi-appareils', '.midi-appareil.actif', '.midi-led', '.midi-nb']) {
  assert.ok(cssMidi.includes(attendu), 'style des appareils MIDI : ' + attendu + ' manquant');
}

/* [REPRISE AUDIO] le moteur MIDI ne demande qu'une reprise à la fois, et le drapeau
   n'est jamais bloqué : succès, échec, délai de sécurité (resume() en attente sans geste),
   ou retour de ctx à l'état « running ». */
{
  const sourceMoteur = lire('sources/moteur/15-midi-moteur.js');
  let resumes = 0, dernier = null, timers = new Map(), prochain = 0;
  const sandbox = vm.createContext({
    console,
    setTimeout: (fn, ms) => { const id = ++prochain; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    ctx: { state: 'suspended', currentTime: 0,
      resume() { resumes++; return { then(ok, err) { dernier = { ok, err }; return this; } }; } },
    S: { midi: { drumCh: 10, mode: 0, target: 0, vcurve: 1, pbr: 2 }, kit: { v: [{ type: 'drum' }] } }
  });
  vm.runInContext(`${sourceMoteur}\n;globalThis.__MIDI_MOTEUR=midi;`, sandbox, { filename: '15-midi-moteur.js' });
  const M = sandbox.__MIDI_MOTEUR;
  for (let i = 0; i < 20; i++) M.on([0xF8], 'essai');
  assert.strictEqual(resumes, 1, 'une rafale de messages ne demande la reprise qu’une fois');
  assert.strictEqual(timers.size, 1, 'un minuteur de sécurité accompagne la demande');
  dernier.ok();
  assert.strictEqual(M.reprise, 0, 'le drapeau se remet à zéro au succès');
  assert.strictEqual(timers.size, 0, 'le minuteur est annulé au succès');
  M.on([0xF8], 'essai');
  assert.strictEqual(resumes, 2, 'après le succès, une nouvelle demande est possible');
  dernier.err();
  assert.strictEqual(M.reprise, 0, 'le drapeau se remet à zéro à l’échec');
  M.on([0xF8], 'essai');
  assert.strictEqual(resumes, 3, 'après l’échec, une nouvelle demande est possible');
  // resume() reste en attente (aucun geste) : le minuteur de sécurité libère le drapeau.
  const ancienOk = dernier.ok;
  [...timers.values()][0].fn();
  assert.strictEqual(M.reprise, 0, 'le minuteur de sécurité libère le drapeau');
  M.on([0xF8], 'essai');
  assert.strictEqual(resumes, 4, 'après le délai de sécurité, une nouvelle demande est possible');
  ancienOk();
  assert.ok(M.reprise, 'la fin de l’ancienne promesse ne libère pas la demande suivante');
  // Retour de ctx à « running » : le drapeau et le minuteur sont libérés sans attendre.
  sandbox.ctx.state = 'running';
  M.on([0xF8], 'essai');
  assert.strictEqual(M.reprise, 0, 'le retour à running libère le drapeau');
  assert.strictEqual(timers.size, 0, 'le minuteur est annulé au retour à running');
  const avant = resumes;
  M.on([0xF8], 'essai');
  assert.strictEqual(resumes, avant, 'aucune nouvelle reprise quand le contexte tourne');
}

/* [ACTIVITÉ MIDI] chaque appareil compte les messages reçus ET envoyés, y compris une horloge F8
   ou une trame de télécommande qui ne passent pas par le routage des notes. */
(async () => {
  /* [SYNCHRO MIDI] le suivi n'existe que si l'accès MIDI est réellement ouvert. */
  await dispo.MIDI.setEnabled(true);
  assert.strictEqual(dispo.MIDI.actif, true, 'MIDI doit être actif pour suivre une horloge');
  dispo.MIDI.test.onMsg([0xF8], {}, 0);
  dispo.MIDI.test.onMsg([0xF8], {}, 0);
  assert.strictEqual(dispo.appels.follow, 1, 'suivre l’horloge ne doit être annoncé qu’au changement');
  assert.strictEqual(dispo.appels.sync, 1, 'la synchro MIDI ne doit être écrite qu’au changement');
  dispo.ST.clockIn = 0;
  dispo.MIDI.test.onMsg([0xF8], {}, 0);
  assert.strictEqual(dispo.appels.follow, 2);
  assert.strictEqual(dispo.appels.sync, 2);

  /* transport : quand HORLOGE RECEIVE est actif, FA/FB/FC doivent piloter le moteur */
  dispo.ST.clockIn = 1;
  const sourceHorloge = { port: { id: 'source-horloge-essai' } };
  const startAvant = dispo.appels.start;
  // Le FA arrive sans aucune impulsion préalable (maître qui vient de démarrer, verrou vide) :
  // il doit à lui seul ouvrir le verrou et lancer la lecture — c'est le cas « ▶ ne fait rien ».
  dispo.MIDI.test.onMsg([0xFA], sourceHorloge, 0);
  assert.strictEqual(dispo.appels.start - startAvant, 1, 'FA reçu sans verrou : TB.ext.start()');
  dispo.MIDI.test.onMsg([0xF8], sourceHorloge, 0);
  assert.ok(dispo.appels.pulse >= 1, 'F8 reçu après le FA : TB.ext.pulse()');
  dispo.MIDI.test.onMsg([0xFB], sourceHorloge, 0);
  assert.strictEqual(dispo.appels.cont, 1, 'FB reçu : TB.ext.cont()');
  dispo.MIDI.test.onMsg([0xFC], sourceHorloge, 0);
  assert.strictEqual(dispo.appels.stop, 1, 'FC reçu : TB.ext.stop()');
  // Après une pause de plus d'une seconde (verrou expiré), le FA suivant du maître doit repartir.
  dispo.horloge.t = 5000;
  const startApresPause = dispo.appels.start;
  dispo.MIDI.test.onMsg([0xFA], sourceHorloge, 0);
  assert.strictEqual(dispo.appels.start - startApresPause, 1, 'FA après expiration du verrou : la lecture repart');
  // Un esclave qui entre en RECEIVE tout en recevant déjà l'horloge (sans FA) rejoint le maître.
  dispo.ST.clockIn = 1;
  dispo.horloge.t = 9000;
  const startAvantJoin = dispo.appels.start;
  dispo.MIDI.test.onMsg([0xF8], sourceHorloge, 0);
  assert.strictEqual(dispo.appels.start - startAvantJoin, 1, 'première impulsion d’un maître qui joue déjà : l’esclave démarre');
  // Hors RECEIVE, l'horloge et le transport MIDI sont ignorés (les notes restent traitées plus haut).
  dispo.ST.clockIn = 0;
  const startHors = dispo.appels.start;
  dispo.MIDI.test.onMsg([0xF8], sourceHorloge, 0);
  dispo.MIDI.test.onMsg([0xFA], sourceHorloge, 0);
  assert.strictEqual(dispo.appels.start, startHors, 'FA hors RECEIVE ne doit pas relancer le transport');
  // MIDI éteint : plus de suivi ni de verrou, même si SYNCHRO MIDI + ESCLAVE sont réglés.
  await dispo.MIDI.setEnabled(false);
  dispo.ST.syncMode = 'midi'; dispo.ST.syncRole = 'slave'; dispo.ST.clockIn = 1;
  const pulsationsMidiOff = dispo.appels.pulse;
  dispo.MIDI.test.onMsg([0xF8], sourceHorloge, 0);
  assert.strictEqual(dispo.appels.pulse, pulsationsMidiOff, 'MIDI éteint : aucune impulsion suivie');
  assert.strictEqual(dispo.MIDI.verrouActif(), false, 'MIDI éteint : aucun verrou d’horloge');

  const recus = [];
  const recusTs = [];
  const entree = { id: 'in-essai', name: 'Clavier essai', state: 'connected' };
  const sortie = {
    id: 'out-essai', name: 'Clavier essai', state: 'connected',
    send(m, ts) { recus.push(Array.from(m)); recusTs.push(ts); }
  };
  const t = contexteMidi(true, 'natif', { inputs: new Map([['in-essai', entree]]), outputs: new Map([['out-essai', sortie]]) });
  await t.MIDI.setEnabled(true);
  const D0 = t.MIDI.devices;
  assert.strictEqual(D0.length, 1, 'un appareil connecté doit apparaître dans MIDI.devices');
  const cle = D0[0].key;
  assert.strictEqual(D0[0].rxN, 0); assert.strictEqual(D0[0].txN, 0);

  // Une horloge F8 est absorbée par la branche horloge de onMsg, avant M.act : elle doit pourtant compter comme reçue.
  t.MIDI.test.onMsg([0xF8], t.MIDI.ins[0], 0);
  let d = t.MIDI.devices.find((x) => x.key === cle);
  assert.strictEqual(d.rxN, 1, 'une horloge F8 reçue doit incrémenter le compteur REÇU');
  assert.strictEqual(d.txDernier, -1e9, 'aucun message envoyé pour l’instant');

  // Une trame NRPN canal 15 doit être comptée sans lever, même sans effet sur le moteur.
  const trame = [0xBE, 99, 0, 0xBE, 98, 7, 0xBE, 102, 65, 0xBE, 103, 0, 0xBE, 6, 0, 0xBE, 38, 127];
  for (let i = 0; i < trame.length; i += 3) t.MIDI.test.onMsg(trame.slice(i, i + 3), t.MIDI.ins[0], 0);
  d = t.MIDI.devices.find((x) => x.key === cle);
  assert.strictEqual(d.rxN, 7, 'chaque message de la trame NRPN doit être compté');

  // Envoi : le compteur ENVOYÉ et la date suivent réellement la sortie Web MIDI.
  assert.strictEqual(t.MIDI.envoyer('', [0x90, 60, 100]), 1);
  assert.deepStrictEqual(recus, [[0x90, 60, 100]]);
  d = t.MIDI.devices.find((x) => x.key === cle);
  assert.strictEqual(d.txDernier, 0, 'le message envoyé doit horodater l’indicateur ENVOYÉ');
  assert.strictEqual(d.txN, 1);

  // [FILTRE PAR APPAREIL] ON/OFF et IN/OUT par appareil, et coupure/réactivation globales.
  assert.strictEqual(t.MIDI.devices.find((x) => x.key === cle).on, 1, 'appareil actif par défaut');
  assert.strictEqual(t.MIDI.devices.find((x) => x.key === cle).dir, 'both', 'sens par défaut : IN+OUT');
  t.MIDI.setDeviceOn(cle, false);
  assert.strictEqual(t.MIDI.devices.find((x) => x.key === cle).on, 0, 'ON/OFF : appareil coupé');
  const rxAvantOff = t.MIDI.devices.find((x) => x.key === cle).rxN;
  t.MIDI.test.onMsg([0x90, 60, 100], t.MIDI.ins[0], 0);
  assert.strictEqual(t.MIDI.devices.find((x) => x.key === cle).rxN, rxAvantOff, 'appareil OFF : aucun message reçu');
  const txAvantOff = recus.length;
  assert.strictEqual(t.MIDI.envoyer('', [0x90, 61, 100]), 0, 'appareil OFF : aucune sortie');
  assert.strictEqual(recus.length, txAvantOff, 'appareil OFF : rien envoyé');
  t.MIDI.setDeviceOn(cle, true);
  assert.strictEqual(t.MIDI.envoyer('', [0x90, 61, 100]), 1, 'appareil réactivé : sortie de nouveau utilisée');
  t.MIDI.setDeviceDir(cle, 'in');
  assert.strictEqual(t.MIDI.envoyer('', [0x90, 62, 100]), 0, 'IN : sorties filtrées');
  const rxAvantIn = t.MIDI.devices.find((x) => x.key === cle).rxN;
  t.MIDI.test.onMsg([0x90, 62, 100], t.MIDI.ins[0], 0);
  assert.strictEqual(t.MIDI.devices.find((x) => x.key === cle).rxN, rxAvantIn + 1, 'IN : entrées conservées');
  t.MIDI.setDeviceDir(cle, 'out');
  const rxAvantOut = t.MIDI.devices.find((x) => x.key === cle).rxN;
  t.MIDI.test.onMsg([0x90, 63, 100], t.MIDI.ins[0], 0);
  assert.strictEqual(t.MIDI.devices.find((x) => x.key === cle).rxN, rxAvantOut, 'OUT : entrées filtrées');
  assert.strictEqual(t.MIDI.envoyer('', [0x90, 63, 100]), 1, 'OUT : sorties conservées');
  t.MIDI.setDeviceDir(cle, 'both');
  t.MIDI.couperAppareils();
  assert.strictEqual(t.MIDI.devices.find((x) => x.key === cle).on, 0, 'COUPER LES APPAREILS : appareil éteint');
  t.MIDI.reactiverAppareils();
  assert.strictEqual(t.MIDI.devices.find((x) => x.key === cle).on, 1, 'TOUT RÉACTIVER : appareil rallumé');

  // [HORLOGE MIDI] émission et réception sont des routes indépendantes de la SYNCHRO.
  // En LINK (même ESCLAVE), TAMBOUR émet l'horloge vers les sorties MIDI (jamais le SMC).
  t.ST.syncMode = 'link'; t.ST.syncRole = 'slave'; t.ST.clockIn = 1; t.ST.clockOut = 1;
  t.TB.playing = true; t.TB.transport.beat = () => 0; t.TB.ctx.currentTime = 0;
  recus.length = 0; t.MIDI.clockOutRefresh();
  assert.ok(recus.some((m) => m[0] === 0xFA), 'LINK esclave : le départ MIDI (FA) part quand même');
  assert.ok(recus.some((m) => m[0] === 0xF8), 'LINK esclave : les impulsions (F8) partent quand même');
  // À l'arrêt : FC, puis l'horloge continue en F8 (24 impulsions par noire, même sans lecture).
  t.TB.playing = false; t.TB.transport.beat = () => null; t.TB.ctx.currentTime = 0.03;
  recus.length = 0; t.MIDI.test.clockOut();
  assert.ok(recus.some((m) => m[0] === 0xFC), 'l’arrêt MIDI (FC) est envoyé aux appareils');
  t.TB.ctx.currentTime = 0.045; t.MIDI.test.clockOut();
  assert.ok(recus.some((m) => m[0] === 0xF8), 'l’horloge F8 continue quand TAMBOUR est arrêté');
  // Émission coupée : plus aucune horloge, quel que soit le mode de synchro.
  t.ST.clockOut = 0; t.MIDI.clockOutStop(true); recus.length = 0; t.MIDI.clockOutRefresh();
  assert.strictEqual(recus.length, 0, 'émission hors : aucune horloge MIDI sortante');
  // [LINK] En session Link partagée, les ticks sont DÉRIVÉS de l'état LinkKit : beat lu à
  // l'heure de rendu (recuMs), une impulsion tous les 1/24 de temps, datée en performance.now.
  t.ST.syncMode = 'link'; t.ST.clockOut = 1; t.ST.clockIn = 1;
  t.TB.playing = true; t.TB.ctx.currentTime = 0;
  t.horloge.t = 1000;
  t.ctx.LINK = { state: { enabled: true, peers: 2, local: false, beat: 2.49, tempo: 120, recuMs: 1000 } };
  recus.length = 0; recusTs.length = 0;
  t.MIDI.test.clockOut();
  const iF8 = recus.findIndex((m) => m[0] === 0xF8);
  assert.ok(iF8 >= 0, 'LINK partagé : une impulsion F8 est émise');
  assert.ok(Math.abs(recusTs[iF8] - 1005) < 0.01,
    'l’impulsion est datée à partir du beat Link (prochain 1/24 de temps) : ' + recusTs[iF8]);
  delete t.ctx.LINK;
  t.TB.playing = false;
  // Réception active avec SYNCHRO = LINK : l'horloge reçue est comptée mais ignorée ; FA ne pilote rien.
  t.horloge.t = 100; t.ST.syncMode = 'link'; t.ST.clockIn = 1;
  const p0 = t.appels.pulse, s0 = t.appels.start;
  t.MIDI.test.onMsg([0xF8], t.MIDI.ins[0], 100);
  t.MIDI.test.onMsg([0xFA], t.MIDI.ins[0], 100);
  assert.strictEqual(t.appels.pulse, p0, 'en LINK, l’horloge reçue est ignorée pour la synchro');
  assert.strictEqual(t.appels.start, s0, 'en LINK, FA reçu ne lance pas la lecture');
  assert.ok(t.MIDI.clock > 0, 'l’impulsion reçue est comptée');
  // SYNCHRO = MIDI + rôle ESCLAVE : l'horloge reçue est suivie et le verrou est actif.
  t.horloge.t = 200; t.ST.syncMode = 'midi'; t.ST.clockIn = 1; t.ST.clockOut = 1;
  t.TB.playing = false; t.TB.transport.beat = () => null; t.TB.ctx.currentTime = 0.06;
  recus.length = 0; t.MIDI.clockOutRefresh();
  t.MIDI.test.onMsg([0xFA], t.MIDI.ins[0], 200);
  assert.strictEqual(t.appels.start - s0, 1, 'SYNCHRO MIDI : FA suivi, TB.ext.start()');
  t.horloge.t = 220;
  t.MIDI.test.onMsg([0xF8], t.MIDI.ins[0], 220);
  assert.ok(t.appels.pulse > p0, 'SYNCHRO MIDI : F8 suivi, TB.ext.pulse()');
  assert.strictEqual(t.MIDI.verrouActif(), true, 'source d’horloge verrouillée après une impulsion');
  assert.strictEqual(t.MIDI.clockFollow > 0, true, 'le suivi d’horloge est compté pour l’esclave MIDI');
  t.horloge.t = 5000;
  assert.strictEqual(t.MIDI.verrouActif(), false, 'verrou expiré après 1 s sans impulsion');
  // SYNCHRO = MIDI avec réception coupée : l'horloge entrante est ignorée.
  t.horloge.t = 6000; t.ST.clockIn = 0;
  const p1 = t.appels.pulse, s1 = t.appels.start;
  t.MIDI.test.onMsg([0xF8], t.MIDI.ins[0], 6000);
  t.MIDI.test.onMsg([0xFA], t.MIDI.ins[0], 6000);
  assert.strictEqual(t.appels.pulse, p1, 'réception hors : F8 ignoré');
  assert.strictEqual(t.appels.start, s1, 'réception hors : FA ignoré');
  // SYNCHRO = MIDI + rôle MAÎTRE : TAMBOUR émet l'horloge et ignore celle qu'il reçoit.
  t.horloge.t = 7000; t.ST.syncRole = 'master'; t.ST.clockIn = 1; t.ST.clockOut = 1;
  const p2 = t.appels.pulse, s2 = t.appels.start, c2 = t.MIDI.clockFollow;
  t.MIDI.test.onMsg([0xF8], t.MIDI.ins[0], 7000);
  t.MIDI.test.onMsg([0xFA], t.MIDI.ins[0], 7000);
  assert.strictEqual(t.appels.pulse, p2, 'MAÎTRE MIDI : F8 entrant ignoré');
  assert.strictEqual(t.appels.start, s2, 'MAÎTRE MIDI : FA entrant ignoré');
  assert.strictEqual(t.MIDI.clockFollow, c2, 'MAÎTRE MIDI : aucune impulsion suivie');
  assert.strictEqual(t.MIDI.verrouActif(), false, 'MAÎTRE MIDI : pas de verrou d’horloge entrante');
  t.TB.playing = true; t.TB.transport.beat = () => 0; t.TB.ctx.currentTime = 0.07;
  recus.length = 0; t.MIDI.clockOutRefresh();
  assert.ok(recus.some((m) => m[0] === 0xFA), 'MAÎTRE MIDI : FA émis');
  assert.ok(recus.some((m) => m[0] === 0xF8), 'MAÎTRE MIDI : F8 émis');
  // Un ESCLAVE n'émet jamais l'horloge, même si l'ancien réglage clockOut traîne.
  t.ST.syncRole = 'slave'; t.ST.clockIn = 1; t.ST.clockOut = 1;
  t.MIDI.clockOutStop(true); recus.length = 0; t.MIDI.clockOutRefresh();
  assert.strictEqual(recus.length, 0, 'ESCLAVE MIDI : aucune horloge émise');
  t.MIDI.clockOutStop(true); t.ST.syncMode = 'off'; t.ST.clockOut = 0; t.ST.clockIn = 0;
  t.TB.playing = false; t.TB.transport.beat = () => null;

  // Un appareil retiré disparaît et son compteur est oublié : un rebranchement repart à zéro.
  entree.state = 'disconnected'; sortie.state = 'disconnected';
  t.MIDI.bind();
  assert.strictEqual(t.MIDI.devices.length, 0);
  entree.state = 'connected'; sortie.state = 'connected';
  t.MIDI.bind();
  d = t.MIDI.devices.find((x) => x.key === cle);
  assert(d && d.rxN === 0 && d.txN === 0, 'rebrancher un appareil doit repartir de compteurs à zéro');

  console.log('✓ tests MIDI : façade, notes simulées, désabonnement, absence d’accès direct, activité par appareil, horloge indépendante de la synchro');
})().catch((e) => { console.error(e); process.exitCode = 1; });
