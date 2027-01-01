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
  const ST = { sync: { link: false, linkStartStop: true, linkOffsetMs: 0, ext: false, extSource: '', extDelayMs: 0, repliRole: 'master' }, ctrls: {}, smcNames: {}, learnMode: false, ledMode: 'notes', autoSmc: true, smcSwap: false, smcProfile: true };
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

/* La page SYNC & MIDI expose les ports avec TRACK / SYNC / REMOTE et l'activité par direction. */
const pageMidi = lire('interface/ui-reglages.js'), cssMidi = lire('interface/style.css');
for (const attendu of ["class: 'midi-appareils sync-ports'", "'TRACK · SYNC · REMOTE'", 'MIDI.setDevicePerm', 'MIDI.setDeviceClockDelay', 'MIDI.setSyncSourcePreference', 'SUIVRE HORLOGE (EXT)', 'PANIQUE · TOUT COUPER']) {
  assert.ok(pageMidi.includes(attendu), 'page SYNC & MIDI : ' + attendu + ' manquant');
}
for (const attendu of ['.sync-bar', '.sync-offset', '.sync-ports', '.sync-chk', '.midi-led', '.midi-nb']) {
  assert.ok(cssMidi.includes(attendu), 'style SYNC & MIDI : ' + attendu + ' manquant');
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
  /* [SYNC & MIDI] EXT : suit une seule source, choisie parmi les entrées dont SYNC est coché. */
  await dispo.MIDI.setEnabled(true);
  assert.strictEqual(dispo.MIDI.actif, true, 'MIDI doit être actif pour suivre une horloge');
  dispo.MIDI.test.onMsg([0xF8], {}, 0);
  dispo.MIDI.test.onMsg([0xF8], {}, 0);
  assert.strictEqual(dispo.appels.follow, 1, 'suivre l’horloge ne doit être annoncé qu’au changement');
  assert.strictEqual(dispo.appels.sync, 1, 'la synchro MIDI ne doit être écrite qu’au changement');
  assert.ok(dispo.MIDI.clock > 0, 'une impulsion F8 est comptée même hors EXT');

  const srcA = { phys: 'source-a', port: { id: 'source-a' }, label: 'Source A' };
  const srcB = { phys: 'source-b', port: { id: 'source-b' }, label: 'Source B' };
  dispo.MIDI.setDevicePerm('source-a', 'in', 'sync', true);
  dispo.MIDI.setDevicePerm('source-b', 'in', 'sync', true);
  dispo.ST.sync.ext = true;
  dispo.MIDI.setSyncSourcePreference('source-a');
  assert.strictEqual(dispo.ST.sync.extSource, 'source-a');

  // FA sans impulsion préalable ouvre le verrou et démarre ; F8 suit.
  const startAvant = dispo.appels.start;
  dispo.MIDI.test.onMsg([0xFA], srcA, 0);
  assert.strictEqual(dispo.appels.start - startAvant, 1, 'FA de la source EXT : TB.ext.start()');
  dispo.MIDI.test.onMsg([0xF8], srcA, 0);
  assert.ok(dispo.appels.pulse >= 1, 'F8 de la source EXT : TB.ext.pulse()');
  dispo.MIDI.test.onMsg([0xFB], srcA, 0);
  assert.strictEqual(dispo.appels.cont, 1, 'FB reçu : TB.ext.cont()');
  dispo.MIDI.test.onMsg([0xFC], srcA, 0);
  assert.strictEqual(dispo.appels.stop, 1, 'FC reçu : TB.ext.stop()');

  // Une autre source, même avec SYNC coché, n'est jamais suivie tant qu'elle n'est pas choisie.
  const p0 = dispo.appels.pulse, s0 = dispo.appels.start;
  dispo.MIDI.test.onMsg([0xF8], srcB, 0);
  dispo.MIDI.test.onMsg([0xFA], srcB, 0);
  assert.strictEqual(dispo.appels.pulse, p0, 'seule la source EXT choisie est suivie');
  assert.strictEqual(dispo.appels.start, s0, 'FA d’une autre source ignoré');
  assert.strictEqual(dispo.MIDI.syncSource, 'source-a', 'le verrou reste sur la source choisie');

  // Après une pause de plus d'une seconde, le FA suivant de la source repart.
  dispo.horloge.t = 5000;
  const startApresPause = dispo.appels.start;
  dispo.MIDI.test.onMsg([0xFA], srcA, 0);
  assert.strictEqual(dispo.appels.start - startApresPause, 1, 'FA après expiration du verrou : la lecture repart');

  // Première impulsion d'une source qui joue déjà : TAMBOUR démarre.
  dispo.horloge.t = 9000;
  const startAvantJoin = dispo.appels.start;
  dispo.MIDI.test.onMsg([0xF8], srcA, 0);
  assert.strictEqual(dispo.appels.start - startAvantJoin, 1, 'première impulsion d’une source qui joue déjà : démarrage');

  // Changement de source : le verrou de l'ancienne tombe, la nouvelle prend la main.
  dispo.MIDI.setSyncSourcePreference('source-b');
  const p1 = dispo.appels.pulse;
  dispo.MIDI.test.onMsg([0xF8], srcA, 0);
  assert.strictEqual(dispo.appels.pulse, p1, 'ancienne source ignorée après changement');
  dispo.MIDI.test.onMsg([0xF8], srcB, 0);
  assert.ok(dispo.appels.pulse > p1, 'nouvelle source suivie');
  assert.strictEqual(dispo.MIDI.syncSource, 'source-b');
  dispo.horloge.t = 9100;
  assert.strictEqual(dispo.MIDI.verrouActif(), true, 'source EXT verrouillée après une impulsion');
  dispo.horloge.t = 12000;
  assert.strictEqual(dispo.MIDI.verrouActif(), false, 'verrou expiré après 1 s sans impulsion');

  // Source non cochée SYNC : plus de suivi, EXT reste armé.
  dispo.MIDI.setDevicePerm('source-b', 'in', 'sync', false);
  const p2 = dispo.appels.pulse;
  dispo.horloge.t = 12100;
  dispo.MIDI.test.onMsg([0xF8], srcB, 0);
  assert.strictEqual(dispo.appels.pulse, p2, 'SYNC décoché sur la source : impulsion ignorée');
  dispo.MIDI.setDevicePerm('source-b', 'in', 'sync', true);

  // MIDI éteint : plus de suivi ni de verrou.
  dispo.horloge.t = 12200;
  await dispo.MIDI.setEnabled(false);
  const pulsationsMidiOff = dispo.appels.pulse;
  dispo.MIDI.test.onMsg([0xF8], srcB, 0);
  assert.strictEqual(dispo.appels.pulse, pulsationsMidiOff, 'MIDI éteint : aucune impulsion suivie');
  assert.strictEqual(dispo.MIDI.verrouActif(), false, 'MIDI éteint : aucun verrou d’horloge');

  /* ---- appareil réel simulé : permissions, compteurs, horloge de sortie ---- */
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
  assert.strictEqual(D0[0].in.track, true, 'permission TRACK entrée par défaut');
  assert.strictEqual(D0[0].in.sync, false, 'permission SYNC entrée par défaut');
  assert.strictEqual(D0[0].out.track, true, 'permission TRACK sortie par défaut');
  assert.strictEqual(D0[0].out.remote, true, 'permission REMOTE sortie par défaut');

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

  // Permissions TRACK : une note n'est jouée que si TRACK entrée est coché (REMOTE coupé pour isoler).
  t.MIDI.setDevicePerm(cle, 'in', 'remote', false);
  t.MIDI.setDevicePerm(cle, 'in', 'track', false);
  const onAvant = t.appels.on;
  t.MIDI.test.onMsg([0x90, 60, 100], t.MIDI.ins[0], 0);
  assert.strictEqual(t.appels.on, onAvant, 'TRACK entrée décoché : la note ne joue pas');
  t.MIDI.setDevicePerm(cle, 'in', 'track', true);
  t.MIDI.test.onMsg([0x90, 60, 100], t.MIDI.ins[0], 0);
  assert.strictEqual(t.appels.on, onAvant + 1, 'TRACK entrée coché : la note joue');
  t.MIDI.test.onMsg([0x80, 60, 0], t.MIDI.ins[0], 0);
  t.MIDI.setDevicePerm(cle, 'in', 'remote', true);

  // Anciens raccourcis ON/OFF et IN/OUT : conservés comme cases.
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

  // [SYNC OUT] l'horloge ne sort que vers les ports dont out.sync est coché.
  t.ST.sync.link = false; t.ST.sync.ext = false; t.ST.sync.extSource = '';
  t.MIDI.setDeviceClock(cle, true);
  t.TB.playing = true; t.TB.transport.beat = () => 0; t.TB.ctx.currentTime = 0; t.horloge.t = 0;
  recus.length = 0; recusTs.length = 0;
  t.MIDI.clockOutRefresh();
  assert.ok(recus.some((m) => m[0] === 0xFA), 'SYNC OUT : le départ MIDI (FA) part');
  // À l'arrêt : FC, puis l'horloge continue en F8 (24 impulsions par noire, même sans lecture).
  t.TB.playing = false; t.TB.transport.beat = () => null; t.TB.ctx.currentTime = 0.03;
  recus.length = 0; t.MIDI.test.clockOut();
  assert.ok(recus.some((m) => m[0] === 0xFC), 'l’arrêt MIDI (FC) est envoyé au port SYNC');
  t.TB.ctx.currentTime = 0.045; t.MIDI.test.clockOut();
  assert.ok(recus.some((m) => m[0] === 0xF8), 'l’horloge F8 continue quand TAMBOUR est arrêté');

  // En lecture, décocher SYNC envoie FC à ce port et arrête son horloge.
  t.TB.playing = true; t.TB.transport.beat = () => 0.52; t.TB.ctx.currentTime = 0; t.horloge.t = 0;
  recus.length = 0; recusTs.length = 0; t.MIDI.clockOutRefresh();
  assert.ok(recus.some((m) => m[0] === 0xF8), 'SYNC OUT en lecture : F8 émis');
  recus.length = 0; t.MIDI.setDeviceClock(cle, false);
  assert.ok(recus.some((m) => m[0] === 0xFC), 'décocher SYNC en lecture envoie FC à ce port');
  recus.length = 0; t.MIDI.clockOutRefresh();
  assert.strictEqual(recus.length, 0, 'SYNC OUT décoché : plus aucune horloge sortante');
  t.TB.playing = false; t.TB.transport.beat = () => null;

  // [LINK] En session Link partagée, les ticks sont DÉRIVÉS de l'état LinkKit : beat lu à
  // l'heure de rendu (recuMs), une impulsion tous les 1/24 de temps, datée en performance.now.
  t.ST.sync.link = true; t.ST.sync.ext = false; t.ST.sync.extSource = '';
  t.MIDI.setDeviceClock(cle, true);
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
  t.ST.sync.link = false;
  t.TB.playing = false;

  // [EXT] avec la source choisie : FA/F8 sont suivis ; sans verrou, rien ne pilote.
  t.horloge.t = 200; t.ST.sync.ext = true; t.ST.sync.extSource = cle;
  t.MIDI.setDevicePerm(cle, 'in', 'sync', true);
  t.TB.playing = false; t.TB.transport.beat = () => null; t.TB.ctx.currentTime = 0.06;
  recus.length = 0; t.MIDI.clockOutRefresh();
  const sAvant = t.appels.start, pAvant = t.appels.pulse;
  t.MIDI.test.onMsg([0xFA], t.MIDI.ins[0], 200);
  assert.strictEqual(t.appels.start - sAvant, 1, 'EXT : FA de la source choisi, TB.ext.start()');
  t.horloge.t = 220;
  t.MIDI.test.onMsg([0xF8], t.MIDI.ins[0], 220);
  assert.ok(t.appels.pulse > pAvant, 'EXT : F8 suivi, TB.ext.pulse()');
  assert.strictEqual(t.MIDI.verrouActif(), true, 'source EXT verrouillée après une impulsion');
  assert.strictEqual(t.MIDI.clockFollow > 0, true, 'le suivi d’horloge est compté pour EXT');
  t.horloge.t = 5000;
  assert.strictEqual(t.MIDI.verrouActif(), false, 'verrou expiré après 1 s sans impulsion');
  // EXT coupé : l'horloge entrante est ignorée.
  t.horloge.t = 6000; t.ST.sync.ext = false;
  const pExt1 = t.appels.pulse, sExt1 = t.appels.start;
  t.MIDI.test.onMsg([0xF8], t.MIDI.ins[0], 6000);
  t.MIDI.test.onMsg([0xFA], t.MIDI.ins[0], 6000);
  assert.strictEqual(t.appels.pulse, pExt1, 'EXT coupé : F8 ignoré');
  assert.strictEqual(t.appels.start, sExt1, 'EXT coupé : FA ignoré');
  t.MIDI.setDeviceClock(cle, false);
  t.MIDI.clockOutStop(true);

  // Un appareil retiré disparaît et son compteur est oublié : un rebranchement repart à zéro.
  entree.state = 'disconnected'; sortie.state = 'disconnected';
  t.MIDI.bind();
  assert.strictEqual(t.MIDI.devices.length, 0);
  entree.state = 'connected'; sortie.state = 'connected';
  t.MIDI.bind();
  d = t.MIDI.devices.find((x) => x.key === cle);
  assert(d && d.rxN === 0 && d.txN === 0, 'rebrancher un appareil doit repartir de compteurs à zéro');

  /* ---- plusieurs sorties : SYNC OUT par port, délai, FC ciblé, source EXT sans renvoi ---- */
  const rA = [], rB = [], tsA = [], tsB = [];
  const sortieA = { id: 'out-a', name: 'Sortie A', state: 'connected', send(m, ts) { rA.push(Array.from(m)); tsA.push(ts); } };
  const sortieB = { id: 'out-b', name: 'Sortie B', state: 'connected', send(m, ts) { rB.push(Array.from(m)); tsB.push(ts); } };
  const m = contexteMidi(true, 'natif', { inputs: new Map(), outputs: new Map([['out-a', sortieA], ['out-b', sortieB]]) });
  await m.MIDI.setEnabled(true);
  const kA = m.MIDI.devices.find((x) => x.name === 'Sortie A').key;
  const kB = m.MIDI.devices.find((x) => x.name === 'Sortie B').key;
  m.ST.sync.link = false; m.ST.sync.ext = false; m.ST.sync.extSource = '';
  m.MIDI.setDeviceClock(kA, true); m.MIDI.setDeviceClock(kB, true);
  m.TB.playing = true; m.TB.transport.beat = () => 0.52; m.TB.ctx.currentTime = 0; m.horloge.t = 0;
  m.MIDI.clockOutStop(false);
  rA.length = 0; rB.length = 0;
  m.MIDI.clockOutRefresh();
  assert.ok(rA.some((x) => x[0] === 0xF8), 'deux sorties SYNC : A reçoit F8');
  assert.ok(rB.some((x) => x[0] === 0xF8), 'deux sorties SYNC : B reçoit F8');
  rA.length = 0; rB.length = 0;
  m.MIDI.setDeviceClock(kB, false);
  assert.ok(rB.some((x) => x[0] === 0xFC), 'décocher SYNC sur B en lecture : FC à B');
  assert.ok(!rB.some((x) => x[0] === 0xF8), 'B ne reçoit plus d’impulsion après FC');
  assert.ok(!rA.some((x) => x[0] === 0xFC), 'A ne reçoit pas le FC destiné à B');

  // Délai par port : positif = plus tard.
  m.TB.playing = false; m.MIDI.clockOutStop(false);
  m.MIDI.setDeviceClock(kB, true);
  m.MIDI.setDeviceClockDelay(kA, 0); m.MIDI.setDeviceClockDelay(kB, 10);
  m.TB.playing = true; m.TB.transport.beat = () => 0.52; m.TB.ctx.currentTime = 0; m.horloge.t = 0;
  rA.length = 0; rB.length = 0; tsA.length = 0; tsB.length = 0;
  m.MIDI.clockOutRefresh();
  const iA = rA.findIndex((x) => x[0] === 0xF8), iB = rB.findIndex((x) => x[0] === 0xF8);
  assert.ok(iA >= 0 && iB >= 0, 'délai : les deux ports reçoivent F8');
  assert.ok(Math.abs((tsB[iB] - tsA[iA]) - 10) < 0.01, 'délai positif : B est daté 10 ms plus tard');

  // Délai négatif : l'avance de planification s'élargit pour ne pas perdre les ticks.
  m.TB.playing = false; m.MIDI.clockOutStop(false);
  m.MIDI.setDeviceClockDelay(kA, 0); m.MIDI.setDeviceClockDelay(kB, -30);
  m.TB.playing = true; m.TB.transport.beat = () => 0.49; m.TB.ctx.currentTime = 0; m.horloge.t = 0;
  rA.length = 0; rB.length = 0;
  m.MIDI.clockOutRefresh();
  const nA = rA.filter((x) => x[0] === 0xF8).length, nB = rB.filter((x) => x[0] === 0xF8).length;
  assert.ok(nB > nA, 'délai négatif : la fenêtre de planification avance et B reçoit le tick supplémentaire (' + nA + ' vs ' + nB + ')');

  // Une source EXT ne reçoit jamais sa propre horloge (même phys) ; les autres sorties SYNC continuent.
  m.TB.playing = false; m.MIDI.clockOutStop(false);
  m.MIDI.setDeviceClockDelay(kA, 0); m.MIDI.setDeviceClockDelay(kB, 0);
  m.ST.sync.ext = true; m.ST.sync.extSource = kB;
  m.MIDI.setDevicePerm(kB, 'in', 'sync', true);
  m.TB.playing = true; m.TB.transport.beat = () => 0.52; m.TB.ctx.currentTime = 0; m.horloge.t = 0;
  rA.length = 0; rB.length = 0;
  m.MIDI.clockOutRefresh();
  assert.strictEqual(rB.length, 0, 'la source EXT ne reçoit pas sa propre horloge');
  assert.ok(rA.some((x) => x[0] === 0xF8), 'une autre sortie SYNC reçoit l’horloge');
  m.MIDI.clockOutStop(true);

  console.log('✓ tests MIDI : façade, notes simulées, activité, permissions TRACK/SYNC/REMOTE, horloge par port');
})().catch((e) => { console.error(e); process.exitCode = 1; });
