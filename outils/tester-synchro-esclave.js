#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — synchro (autorité) et rôle MAÎTRE / ESCLAVE.
 *
 * Modèle vérifié ici :
 *   - SYNCHRO = OFF · LINK · MIDI ; seul ce réglage décide qui pilote tempo et transport.
 *   - En LINK et en MIDI, rôle MAÎTRE / ESCLAVE.
 *   - En SYNCHRO MIDI : le MAÎTRE émet l'horloge et ignore l'entrée, l'ESCLAVE suit l'horloge reçue.
 *     En ESCLAVE, les gestes locaux de lecture / arrêt / tempo sont ignorés SEULEMENT quand une horloge
 *     est réellement verrouillée ; sinon il garde la main.
 *   - En OFF et LINK, MIDI CLOCK ENVOI / RÉCEPTION restent des routes indépendantes de la SYNCHRO.
 *   - L'ordre reçu du maître (CTRL.transportDistant) s'applique toujours.
 *   - Migration des anciennes sauvegardes ('midi-receive', 'midi-send', sans syncMode).
 *
 * Usage : node outils/tester-synchro-esclave.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'interface/controle.js'), 'utf8');
const reglages = fs.readFileSync(path.join(ROOT, 'interface/ui-reglages.js'), 'utf8');
assert.ok(reglages.includes("seg(['OFF', 'LINK', 'MIDI']"), 'la SYNCHRO doit proposer OFF, LINK et MIDI');
assert.ok(reglages.includes("line('MIDI CLOCK ENVOI'"), 'le réglage MIDI CLOCK ENVOI doit être indépendant de SYNCHRO');
assert.ok(reglages.includes("line('MIDI CLOCK RÉCEPTION'"), 'le réglage MIDI CLOCK RÉCEPTION doit être indépendant de SYNCHRO');
assert.ok(!/MIDI SEND|MIDI RECEIVE/.test(reglages), 'les anciens modes exclusifs MIDI SEND / MIDI RECEIVE ne doivent plus être proposés');
assert.ok(reglages.includes("if (ST.syncMode === 'link' || ST.syncMode === 'midi') {") && reglages.includes("line('RÔLE', roleSeg"),
  'le rôle MAÎTRE/ESCLAVE doit être proposé en SYNCHRO LINK et MIDI');
assert.ok(reglages.includes('Ableton Link') && reglages.includes('LINK :'),
  'la SYNCHRO LINK doit être présentée comme Ableton Link (LinkKit)');
const lien = fs.readFileSync(path.join(ROOT, 'interface/ui-link.js'), 'utf8');
assert.ok(/function setRole\(role\)[\s\S]*?ST\.clockIn = esclave \? 1 : 0;[\s\S]*?ST\.clockOut = esclave \? 0 : 1;/.test(lien),
  'changer de rôle en SYNCHRO MIDI doit basculer la route d’horloge (MAÎTRE émet, ESCLAVE reçoit)');

const log = { toasts: [], plays: 0, stops: 0, bpms: [] };
const TB = {
  S: { bpm: 120, pat: {} },
  play() { log.plays++; },
  stop() { log.stops++; },
  setBpm(v) { log.bpms.push(v); TB.S.bpm = v; },
  metro: { set() {} }
};
const stockage = {};
const STORE = {
  lireTexte: (k) => Object.prototype.hasOwnProperty.call(stockage, k) ? stockage[k] : null,
  ecrireTexte: (k, v) => { stockage[k] = v; return true; }
};
const ctx = vm.createContext({
  console,
  performance: { now: () => 0 },
  setTimeout: () => 0, clearTimeout: () => {},
  UI: { toast: (m) => log.toasts.push(String(m)) },
  TB, STORE,
  MIDI: { verrouActif: () => false, uncatch() {}, importMaps() {}, syncSource: '', clockOutRefresh() {}, clockOutStop() {}, rafraichirSuivi() {} },
  PARAMS: { from01: (m, x) => Math.round(m.min + x * (m.max - m.min)) }
});
ctx.window = ctx; ctx.globalThis = ctx;
vm.runInContext(source + '\n;globalThis.CTRL = CTRL; globalThis.ST = ST;', ctx, { filename: 'controle.js' });
const CTRL = ctx.CTRL, ST = ctx.ST;
const reset = () => { log.toasts.length = 0; log.plays = 0; log.stops = 0; log.bpms.length = 0; TB.S.bpm = 120; };
const espererInchange = () => { assert.strictEqual(log.plays, 0, 'aucune lecture locale'); assert.strictEqual(log.stops, 0, 'aucun arrêt local'); assert.deepStrictEqual(log.bpms, [], 'aucun BPM local'); };
const verrouMidi = (actif) => { ctx.MIDI.verrouActif = () => !!actif; };

// 0. Migration des anciennes sauvegardes vers le nouveau modèle.
const charger = (o) => {
  stockage['tambour5.interface.v1'] = JSON.stringify(o);
  ST.syncMode = 'off'; ST.syncRole = 'master'; ST.clockOut = 0; ST.clockIn = 0;
  assert.strictEqual(CTRL.loadUI(), true, 'sauvegarde lisible');
};
charger({ syncMode: 'midi-receive', syncRole: 'slave' });
assert.strictEqual(ST.syncMode, 'midi'); assert.strictEqual(ST.syncRole, 'slave'); assert.strictEqual(ST.clockIn, 1); assert.strictEqual(ST.clockOut, 0, 'MIDI RECEIVE → SYNCHRO MIDI + ESCLAVE (réception)');
charger({ syncMode: 'midi-send', syncRole: 'master' });
assert.strictEqual(ST.syncMode, 'midi'); assert.strictEqual(ST.syncRole, 'master'); assert.strictEqual(ST.clockOut, 1); assert.strictEqual(ST.clockIn, 0, 'MIDI SEND → SYNCHRO MIDI + MAÎTRE (émission)');
charger({ clockIn: 2, clockOut: true, linkRole: 'maitre' });
assert.strictEqual(ST.syncMode, 'midi'); assert.strictEqual(ST.syncRole, 'slave'); assert.strictEqual(ST.clockIn, 1); assert.strictEqual(ST.clockOut, 0, 'ancien clockIn → SYNCHRO MIDI + ESCLAVE');
stockage['tambour5.link'] = JSON.stringify({ on: true });
charger({ linkRole: 'esclave' });
assert.strictEqual(ST.syncMode, 'link'); assert.strictEqual(ST.syncRole, 'slave', 'ancien LINK actif → SYNCHRO LINK');
stockage['tambour5.link'] = JSON.stringify({ on: false });
charger({ linkRole: 'maitre' });
assert.strictEqual(ST.syncMode, 'off', 'ancien LINK éteint → SYNCHRO OFF');
charger({ syncMode: 'link', syncRole: 'master', clockOut: true, clockIn: 1 });
assert.strictEqual(ST.syncMode, 'link'); assert.strictEqual(ST.clockOut, 1); assert.strictEqual(ST.clockIn, 1, 'LINK + horloge MIDI indépendante conservés');
charger({ syncMode: 'midi', syncRole: 'master', clockOut: true, clockIn: 1 });
assert.strictEqual(ST.syncMode, 'midi'); assert.strictEqual(ST.syncRole, 'slave'); assert.strictEqual(ST.clockIn, 1); assert.strictEqual(ST.clockOut, 0, 'ancien SYNCHRO MIDI (sans syncModel) → ESCLAVE, comme avant');
charger({ syncModel: 3, syncMode: 'midi', syncRole: 'master', clockIn: 0, clockOut: 1 });
assert.strictEqual(ST.syncRole, 'master'); assert.strictEqual(ST.clockOut, 1); assert.strictEqual(ST.clockIn, 0, 'nouveau modèle : MAÎTRE MIDI conservé, émission seule');
charger({ syncModel: 3, syncMode: 'midi', syncRole: 'slave', clockIn: 1, clockOut: 1 });
assert.strictEqual(ST.syncRole, 'slave'); assert.strictEqual(ST.clockIn, 1); assert.strictEqual(ST.clockOut, 0, 'nouveau modèle : ESCLAVE MIDI, réception seule');

// 1. LINK · MAÎTRE : ses gestes locaux commandent, comme avant.
reset(); ST.syncMode = 'link'; ST.syncRole = 'master'; ST.clockIn = 1; ST.clockOut = 1; verrouMidi(true); ctx.LINK = { on: true, state: { masterId: 'moi', master: true } };
CTRL.fire('playstop');
CTRL.set01('bpm', 0.5);
assert.strictEqual(log.plays, 1, 'le maître LINK lance la lecture');
assert.deepStrictEqual(log.bpms, [140], 'le maître LINK fixe le tempo, même si une horloge MIDI reçue est verrouillée');

// 2. LINK · ESCLAVE avec un maître présent : tout geste local est refusé.
reset(); ST.syncRole = 'slave'; ctx.LINK = { on: true, state: { masterId: 'maitre', master: false } }; verrouMidi(false);
CTRL.fire('playstop'); CTRL.fire('play'); CTRL.fire('stop');
CTRL.set01('bpm', 0.5);
espererInchange();
assert.ok(log.toasts.some((t) => /ESCLAVE/.test(t)), 'l’esclave explique pourquoi le geste est refusé');
CTRL.transportDistant(true); assert.strictEqual(log.plays, 1, 'l’ordre de lecture du maître s’applique');
CTRL.transportDistant(false); assert.strictEqual(log.stops, 1, 'l’ordre d’arrêt du maître s’applique');

// 3. LINK · ESCLAVE sans maître présent : il reste maître de son transport.
reset(); ST.syncRole = 'slave'; ctx.LINK = { on: true, state: { masterId: '', master: false } };
CTRL.fire('playstop'); CTRL.set01('bpm', 0.5);
assert.strictEqual(log.plays, 1, 'esclave LINK sans maître : lecture locale possible');
assert.deepStrictEqual(log.bpms, [140], 'esclave LINK sans maître : tempo local possible');

// 3 bis. Un second MAÎTRE qui perd l'élection est un esclave EFFECTIF : il ne décide pas non plus.
reset(); ST.syncRole = 'master'; ctx.LINK = { on: true, state: { masterId: 'autre', master: false, conflit: true } };
CTRL.fire('playstop'); CTRL.set01('bpm', 0.5);
espererInchange();

// 4. SYNCHRO MIDI avec horloge verrouillée : TAMBOUR est l'esclave de l'horloge, ses gestes locaux ne décident rien.
reset(); ST.syncMode = 'midi'; ST.syncRole = 'slave'; ST.clockIn = 1; ST.clockOut = 0; verrouMidi(true);
ctx.LINK = { on: true, state: { masterId: 'maitre', master: false } };
CTRL.fire('playstop'); CTRL.fire('play'); CTRL.fire('stop'); CTRL.set01('bpm', 0.5);
espererInchange();
assert.ok(log.toasts.some((t) => /MIDI ESCLAVE/.test(t)), 'en SYNCHRO MIDI, l’esclave explique que l’horloge commande');
CTRL.transportDistant(true); assert.strictEqual(log.plays, 1, 'l’ordre reçu du maître s’applique aussi en SYNCHRO MIDI');

// 5. SYNCHRO MIDI sans horloge verrouillée : rien ne pilote, TAMBOUR garde la main (même si un état LINK traîne).
reset(); ST.syncMode = 'midi'; ST.syncRole = 'slave'; ST.clockIn = 1; ST.clockOut = 0; verrouMidi(false);
ctx.LINK = { on: true, state: { masterId: 'maitre', master: false } };
CTRL.fire('playstop'); CTRL.set01('bpm', 0.25);
assert.strictEqual(log.plays, 1, 'SYNCHRO MIDI sans verrou : lecture locale possible');
assert.deepStrictEqual(log.bpms, [90], 'SYNCHRO MIDI sans verrou : tempo local possible');

// 6. L'horloge émise (clockOut) ne change jamais le rôle : seul le mode de SYNCHRO décide.
reset(); ST.syncMode = 'off'; ST.clockOut = 1; ST.clockIn = 1; verrouMidi(false);
ctx.LINK = { on: false, state: null };
CTRL.fire('playstop'); CTRL.set01('bpm', 0.25);
assert.strictEqual(log.plays, 1, 'SYNCHRO OFF + horloge émise : TAMBOUR reste maître de son transport');
assert.deepStrictEqual(log.bpms, [90], 'SYNCHRO OFF + horloge émise : TAMBOUR reste maître de son tempo');

// 7. Exclusivité de l'autorité : en LINK, seul LINK décide (un verrou MIDI résiduel ne bloque pas un maître LINK) ;
//    en SYNCHRO MIDI, seul le verrou d'horloge décide (l'état LINK résiduel ne bloque pas sans verrou).
reset(); ST.syncMode = 'link'; ST.syncRole = 'master'; ST.clockIn = 1; ST.clockOut = 1; verrouMidi(true);
ctx.LINK = { on: true, state: { masterId: 'moi', master: true } };
CTRL.fire('playstop'); assert.strictEqual(log.plays, 1, 'en LINK maître, le verrou MIDI résiduel n’impose pas le rôle esclave');
reset(); ST.syncMode = 'midi'; ST.clockIn = 1; ST.clockOut = 1; verrouMidi(false);
ctx.LINK = { on: true, state: { masterId: 'maitre', master: false } };
CTRL.fire('playstop'); assert.strictEqual(log.plays, 1, 'en SYNCHRO MIDI sans verrou, l’état LINK résiduel n’impose pas le rôle esclave');

// 8. SYNCHRO MIDI · MAÎTRE : même avec une horloge entrante verrouillée, il garde la main (il n'est pas esclave).
reset(); ST.syncMode = 'midi'; ST.syncRole = 'master'; ST.clockIn = 0; ST.clockOut = 1; verrouMidi(true);
ctx.LINK = { on: true, state: { masterId: 'maitre', master: false } };
CTRL.fire('playstop'); CTRL.set01('bpm', 0.5);
assert.strictEqual(log.plays, 1, 'MAÎTRE MIDI : la lecture locale reste possible');
assert.deepStrictEqual(log.bpms, [140], 'MAÎTRE MIDI : le tempo local reste possible');
assert.ok(!log.toasts.some((t) => /MIDI ESCLAVE/.test(t)), 'MAÎTRE MIDI : aucun refus « MIDI ESCLAVE »');

console.log('✓ synchro : SYNCHRO (OFF/LINK/MIDI), rôles MAÎTRE/ESCLAVE en LINK et MIDI, verrou MIDI conditionnel, migration et horloge MIDI');
