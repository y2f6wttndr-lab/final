#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — SYNC & MIDI (modèle 4) : migration et verrous.
 *
 * Modèle vérifié ici :
 *   - EXT suit une source d'horloge ; LINK et le repli local ; une seule autorité de tempo.
 *   - En LinkKit (tous pairs égaux) aucun geste local n'est verrouillé ; seul le repli local
 *     LINK TAMBOUR (rôle MAÎTRE/ESCLAVE) et EXT verrouillé bloquent lecture/arrêt/tempo.
 *   - SYNC OUT (out.sync) n'est jamais une autorité : il ne bloque rien.
 *   - Migration depuis syncModel 3 et les anciens modes (MIDI SEND/RECEIVE, rôles, clockIn/out).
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
const lien = fs.readFileSync(path.join(ROOT, 'interface/ui-link.js'), 'utf8');
assert.ok(reglages.includes('ABLETON LINK') && reglages.includes('SUIVRE HORLOGE (EXT)'),
  'la page SYNC & MIDI doit proposer LINK et EXT');
assert.ok(reglages.includes("class: 'midi-appareils sync-ports'") && reglages.includes('TRACK') && reglages.includes('REMOTE'),
  'la page SYNC & MIDI doit montrer les ports avec TRACK / SYNC / REMOTE');
assert.ok(!/MIDI SEND|MIDI RECEIVE/.test(reglages), 'les anciens modes exclusifs MIDI SEND / MIDI RECEIVE ne doivent plus être proposés');
assert.ok(lien.includes('function setLink(') && lien.includes('function setExt('),
  'le gestionnaire SYNCHRO doit exposer setLink et setExt');
assert.ok(/function setExt\(on, source\)[\s\S]*?link: on \? false : !!S\.link/.test(lien),
  'armer EXT doit couper LINK');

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
let mapsImportes = 0;
const ctx = vm.createContext({
  console,
  performance: { now: () => 0 },
  setTimeout: () => 0, clearTimeout: () => {},
  UI: { toast: (m) => log.toasts.push(String(m)) },
  TB, STORE,
  MIDI: { verrouActif: () => false, uncatch() {}, importMaps() { mapsImportes++; }, syncSource: '', clockOutRefresh() {}, clockOutStop() {}, rafraichirSuivi() {} },
  PARAMS: { from01: (m, x) => Math.round(m.min + x * (m.max - m.min)) }
});
ctx.window = ctx; ctx.globalThis = ctx;
vm.runInContext(source + '\n;globalThis.CTRL = CTRL; globalThis.ST = ST;', ctx, { filename: 'controle.js' });
const CTRL = ctx.CTRL, ST = ctx.ST;
const reset = () => { log.toasts.length = 0; log.plays = 0; log.stops = 0; log.bpms.length = 0; TB.S.bpm = 120; };
const espererInchange = () => { assert.strictEqual(log.plays, 0, 'aucune lecture locale'); assert.strictEqual(log.stops, 0, 'aucun arrêt local'); assert.deepStrictEqual(log.bpms, [], 'aucun BPM local'); };
const verrouMidi = (actif) => { ctx.MIDI.verrouActif = () => !!actif; };
const syncNeuve = () => { ST.sync = { link: false, linkStartStop: true, linkOffsetMs: 0, ext: false, extSource: '', extDelayMs: 0, repliRole: 'master' }; };

// 0. Migration des anciennes sauvegardes vers le modèle 4.
const charger = (o) => {
  stockage['tambour5.interface.v1'] = JSON.stringify(o);
  ST.ctrls = {};
  assert.strictEqual(CTRL.loadUI(), true, 'sauvegarde lisible');
};
stockage['tambour5.link'] = ''; stockage['tambour5.midiOffset'] = '';
charger({ syncMode: 'midi-receive', syncRole: 'slave', smcNames: { 'SMC-Mixer': true }, maps: [{ type: 'cc', num: 1, target: 'bpm' }], ctrls: { clavier: { on: 1, dir: 'both' } } });
assert.strictEqual(ST.sync.ext, true, 'MIDI RECEIVE → EXT armé');
assert.strictEqual(ST.sync.link, false);
assert.strictEqual(ST.sync.extSource, '', 'source EXT à choisir une fois');
assert.strictEqual(ST.ctrls.clavier.in.sync, true, 'MIDI RECEIVE → entrée SYNC');
assert.strictEqual(ST.ctrls.clavier.out.sync, false, 'MIDI RECEIVE → sortie SYNC non');
assert.ok(!('on' in ST.ctrls.clavier) && !('dir' in ST.ctrls.clavier), 'anciens on/dir migrés en permissions');
assert.strictEqual(ST.smcNames['SMC-Mixer'], true, 'noms SMC conservés après migration');
assert.strictEqual(mapsImportes, 1, 'affectations MIDI learn réimportées après migration');
charger({ syncMode: 'midi-send', syncRole: 'master', ctrls: { clavier: { on: 1, dir: 'both' } } });
assert.strictEqual(ST.sync.ext, false, 'MIDI SEND → EXT non');
assert.strictEqual(ST.ctrls.clavier.out.sync, true, 'MIDI SEND → sortie SYNC');
assert.strictEqual(ST.ctrls.clavier.in.sync, false, 'MIDI SEND → entrée SYNC non');
charger({ clockIn: 2, clockOut: true, linkRole: 'maitre', ctrls: { clavier: { on: 1 } } });
assert.strictEqual(ST.sync.ext, true, 'ancien clockIn → EXT');
assert.strictEqual(ST.sync.link, false);
stockage['tambour5.link'] = JSON.stringify({ on: true });
charger({ linkRole: 'esclave', ctrls: {} });
assert.strictEqual(ST.sync.link, true, 'ancien LINK actif → LINK');
assert.strictEqual(ST.sync.ext, false);
assert.strictEqual(ST.sync.repliRole, 'slave', 'rôle conservé pour le repli local');
stockage['tambour5.link'] = JSON.stringify({ on: false });
charger({ linkRole: 'maitre', ctrls: {} });
assert.strictEqual(ST.sync.link, false, 'ancien LINK éteint → OFF');
charger({ syncMode: 'link', syncRole: 'master', clockOut: true, clockIn: 1, ctrls: { clavier: { on: 1 } } });
assert.strictEqual(ST.sync.link, true);
assert.strictEqual(ST.ctrls.clavier.in.sync, true, 'LINK + réception d’horloge indépendante conservée');
assert.strictEqual(ST.ctrls.clavier.out.sync, true, 'LINK + émission d’horloge indépendante conservée');
charger({ syncMode: 'midi', syncRole: 'master', clockOut: true, clockIn: 1, ctrls: { clavier: { on: 1 } } });
assert.strictEqual(ST.sync.ext, true, 'ancien SYNCHRO MIDI sans modèle → EXT (comme avant)');
assert.strictEqual(ST.ctrls.clavier.out.sync, false, 'ancien SYNCHRO MIDI : pas de sortie SYNC');
charger({ syncModel: 3, syncMode: 'midi', syncRole: 'master', clockIn: 0, clockOut: 1, ctrls: { clavier: { on: 1 } } });
assert.strictEqual(ST.sync.ext, false, 'modèle 3 · MAÎTRE MIDI → EXT non');
assert.strictEqual(ST.ctrls.clavier.out.sync, true, 'modèle 3 · MAÎTRE MIDI → sortie SYNC');
charger({ syncModel: 3, syncMode: 'midi', syncRole: 'slave', clockIn: 1, clockOut: 1, ctrls: { clavier: { on: 1 } } });
assert.strictEqual(ST.sync.ext, true, 'modèle 3 · ESCLAVE MIDI → EXT');
assert.strictEqual(ST.ctrls.clavier.out.sync, false, 'modèle 3 · ESCLAVE MIDI → pas de sortie SYNC');
charger({ syncMode: 'off', ctrls: { clavier: { on: 0, dir: 'both' } } });
assert.deepStrictEqual([ST.ctrls.clavier.in.track, ST.ctrls.clavier.in.sync, ST.ctrls.clavier.in.remote, ST.ctrls.clavier.out.track, ST.ctrls.clavier.out.sync, ST.ctrls.clavier.out.remote], [false, false, false, false, false, false], 'on=0 → toutes les cases décochées');
charger({ syncMode: 'off', ctrls: { clavier: { on: 1, dir: 'in' } } });
assert.strictEqual(ST.ctrls.clavier.out.track, false, 'dir=in → sorties coupées');
assert.strictEqual(ST.ctrls.clavier.in.track, true, 'dir=in → entrées conservées');
stockage['tambour5.midiOffset'] = '20';
charger({ syncModel: 4, sync: { link: false, linkStartStop: false, linkOffsetMs: 12, ext: true, extSource: 'source-a', extDelayMs: 20, repliRole: 'slave' }, ctrls: { a: { in: { track: false, sync: true, remote: false }, out: { track: true, sync: true, remote: false, clockDelayMs: 7 } } } });
assert.strictEqual(ST.sync.linkOffsetMs, 12, 'modèle 4 : décalage LINK conservé');
assert.strictEqual(ST.sync.linkStartStop, false, 'modèle 4 : Start/Stop conservé');
assert.strictEqual(ST.sync.extDelayMs, 20, 'modèle 4 : délai EXT conservé');
assert.strictEqual(ST.ctrls.a.in.sync, true);
assert.strictEqual(ST.ctrls.a.in.track, false);
assert.strictEqual(ST.ctrls.a.out.clockDelayMs, 7, 'modèle 4 : délai d’horloge par port conservé');
stockage['tambour5.midiOffset'] = '';
charger({ syncModel: 4, sync: { link: true, linkStartStop: true, linkOffsetMs: 0, ext: true, extSource: 'x', extDelayMs: 0, repliRole: 'master' }, ctrls: {} });
assert.strictEqual(ST.sync.link, true);
assert.strictEqual(ST.sync.ext, false, 'LINK et EXT ne restent jamais actifs ensemble');

// 1. LinkKit : tous pairs égaux, aucun geste local verrouillé.
reset(); syncNeuve(); ST.sync.link = true; verrouMidi(true);
ctx.LINK = { on: true, moteur: 'linkkit', state: { masterId: 'ableton-link', master: false } };
CTRL.fire('playstop');
CTRL.set01('bpm', 0.5);
assert.strictEqual(log.plays, 1, 'LinkKit : la lecture locale reste possible');
assert.deepStrictEqual(log.bpms, [140], 'LinkKit : le tempo local reste possible');

// 2. Repli local LINK TAMBOUR · ESCLAVE avec un maître présent : gestes locaux refusés.
reset(); syncNeuve(); ST.sync.link = true; ST.sync.repliRole = 'slave'; verrouMidi(false);
ctx.LINK = { on: true, state: { masterId: 'maitre', master: false } };
CTRL.fire('playstop'); CTRL.fire('play'); CTRL.fire('stop');
CTRL.set01('bpm', 0.5);
espererInchange();
assert.ok(log.toasts.some((t) => /LINK ESCLAVE/.test(t)), 'le repli local explique pourquoi le geste est refusé');
CTRL.transportDistant(true); assert.strictEqual(log.plays, 1, 'l’ordre de lecture du maître s’applique');
CTRL.transportDistant(false); assert.strictEqual(log.stops, 1, 'l’ordre d’arrêt du maître s’applique');

// 3. Repli local · ESCLAVE sans maître présent : il garde la main.
reset(); syncNeuve(); ST.sync.link = true; ST.sync.repliRole = 'slave';
ctx.LINK = { on: true, state: { masterId: '', master: false } };
CTRL.fire('playstop'); CTRL.set01('bpm', 0.5);
assert.strictEqual(log.plays, 1, 'esclave LINK sans maître : lecture locale possible');
assert.deepStrictEqual(log.bpms, [140], 'esclave LINK sans maître : tempo local possible');

// 4. EXT avec horloge verrouillée : les gestes locaux ne décident rien.
reset(); syncNeuve(); ST.sync.ext = true; verrouMidi(true);
ctx.LINK = { on: false, state: null };
CTRL.fire('playstop'); CTRL.fire('play'); CTRL.fire('stop'); CTRL.set01('bpm', 0.5);
espererInchange();
assert.ok(log.toasts.some((t) => /HORLOGE EXT/.test(t)), 'EXT verrouillé explique que la source commande');
CTRL.transportDistant(true); assert.strictEqual(log.plays, 1, 'l’ordre reçu de la source s’applique');
CTRL.transportDistant(false); assert.strictEqual(log.stops, 1, 'l’ordre d’arrêt de la source s’applique');

// 5. EXT sans verrou : TAMBOUR garde la main.
reset(); syncNeuve(); ST.sync.ext = true; verrouMidi(false);
ctx.LINK = { on: true, state: { masterId: 'maitre', master: false } };
CTRL.fire('playstop'); CTRL.set01('bpm', 0.25);
assert.strictEqual(log.plays, 1, 'EXT sans verrou : lecture locale possible');
assert.deepStrictEqual(log.bpms, [90], 'EXT sans verrou : tempo local possible');

// 6. SYNC OUT (out.sync) n'est pas une autorité de tempo : rien ne bloque.
reset(); syncNeuve(); ST.sync.link = false; ST.sync.ext = false; verrouMidi(true);
CTRL.fire('playstop'); CTRL.set01('bpm', 0.25);
assert.strictEqual(log.plays, 1, 'aucune autorité : lecture locale possible');
assert.deepStrictEqual(log.bpms, [90], 'aucune autorité : tempo local possible');

// 7. Exclusivité de l'autorité : en LINK, un verrou EXT résiduel ne bloque pas ; en EXT, un état LINK ne bloque pas.
reset(); syncNeuve(); ST.sync.link = true; ST.sync.repliRole = 'master';
ctx.LINK = { on: true, moteur: 'linkkit', state: { masterId: 'moi', master: true } }; verrouMidi(true);
CTRL.fire('playstop'); assert.strictEqual(log.plays, 1, 'en LINK, le verrou EXT résiduel ne bloque pas');
reset(); syncNeuve(); ST.sync.ext = true; verrouMidi(false);
ctx.LINK = { on: true, state: { masterId: 'maitre', master: false } };
CTRL.fire('playstop'); assert.strictEqual(log.plays, 1, 'en EXT sans verrou, l’état LINK résiduel ne bloque pas');

console.log('✓ SYNC & MIDI : migration, EXT/LINK exclusifs, repli local à rôle, SYNC OUT sans verrou');
