#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — gestionnaire SYNC & MIDI (modèle 4).
 *
 * Un EXT armé doit activer MIDI et le mémoriser ; LINK et EXT sont exclusifs ;
 * LINK (LinkKit) active le pont natif. L'émission d'horloge est désormais une
 * permission par port (out.sync), indépendante de l'autorité de tempo.
 *
 * Usage : node outils/tester-synchro-midi.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'interface/ui-link.js'), 'utf8');

const store = {};
let activations = 0;
let sauvegardes = 0, emissions = 0;
const midi = {
  actif: false, rafraichir: 0, coupes: 0,
  async setEnabled(on) { activations++; this.actif = !!on; return true; },
  rafraichirSuivi() { this.rafraichir++; },
  couperSuivi() { this.coupes++; }
};
const ST = { sync: { link: false, linkStartStop: true, linkOffsetMs: 0, ext: false, extSource: '', extDelayMs: 0, repliRole: 'master' } };
const TB = {
  S: { bpm: 120 }, playing: false,
  ext: { follow() {} },
  sync: { set() {}, tempoMaitre() {} },
  transport: { beat: () => null, beatAudible: () => null, shift() {} },
  setBpm() {}
};
const STORE = {
  lireTexte: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
  ecrireTexte: (k, v) => { store[k] = String(v); }
};
const link = { active: false, enabled: false, startStop: true, enable: 0, disable: 0, settings: 0 };
const plugin = {
  linkEnable(o) { link.active = !(o && o.on === false); if (o && o.on) link.enable++; else link.disable++; return Promise.resolve({ enabled: link.active }); },
  linkSetEnabled(o) { link.enabled = !!(o && o.on); return Promise.resolve({ enabled: link.enabled, peers: 0 }); },
  linkSetStartStop(o) { link.startStop = !!(o && o.on); return Promise.resolve({ startStop: link.startStop }); },
  linkState() { return Promise.resolve({ active: link.active, enabled: link.enabled, peers: 0, tempo: 120, phase: 0, playing: false, startStop: link.startStop }); },
  linkSetTempo() { return Promise.resolve(); },
  linkSetPlaying() { return Promise.resolve(); },
  linkSettings() { link.settings++; return Promise.resolve({ shown: true }); }
};
const window = { Capacitor: { Plugins: { TambourNatif: plugin } } };
const ctx = vm.createContext({
  console,
  performance: { now: () => 0 },
  setTimeout: () => 0, clearTimeout() {},
  document: { hidden: false, addEventListener() {} },
  window,
  ST, TB, MIDI: midi, STORE,
  CTRL: { saveUI() { sauvegardes++; }, emit() { emissions++; } }
});
vm.runInContext(src + '\n;globalThis.__SYNCHRO = SYNCHRO; globalThis.__LINK = LINK;', ctx, { filename: 'ui-link.js' });

(async () => {
  const SYNCHRO = ctx.__SYNCHRO;
  // EXT : active MIDI et le mémorise ; aucune autorité LINK.
  midi.actif = false; activations = 0; store['tambour5.midi'] = 'non';
  assert.strictEqual(await SYNCHRO.setExt(true, 'source-a'), true, 'EXT doit s’armer');
  assert.strictEqual(midi.actif, true, 'MIDI doit être activé par EXT');
  assert.strictEqual(activations, 1, 'MIDI.setEnabled(true) doit être appelé');
  assert.strictEqual(store['tambour5.midi'], 'oui', 'le réglage MIDI doit être mémorisé');
  assert.strictEqual(ST.sync.ext, true);
  assert.strictEqual(ST.sync.extSource, 'source-a');
  assert.strictEqual(ST.sync.link, false);
  assert.ok(midi.rafraichir >= 1, 'le suivi est rafraîchi');
  assert.ok(midi.coupes >= 1, 'l’ancien suivi est coupé avant d’armer EXT');
  assert.ok(sauvegardes >= 1 && emissions >= 1, 'l’état est sauvé et annoncé');

  // MIDI déjà actif : aucun nouvel appel d'activation.
  activations = 0;
  assert.strictEqual(await SYNCHRO.setExt(true, 'source-b'), true);
  assert.strictEqual(activations, 0, 'MIDI déjà actif : aucune réactivation');
  assert.strictEqual(ST.sync.extSource, 'source-b');

  // EXT et LINK sont exclusifs dans les deux sens.
  assert.strictEqual(await SYNCHRO.setLink(true), true, 'LINK doit s’activer');
  assert.strictEqual(ST.sync.link, true);
  assert.strictEqual(ST.sync.ext, false, 'LINK coupe EXT');
  assert.strictEqual(link.enabled, true, 'LinkKit activé');
  assert.strictEqual(await SYNCHRO.setExt(true, 'source-a'), true, 'EXT se réarme');
  assert.strictEqual(ST.sync.ext, true);
  assert.strictEqual(ST.sync.link, false, 'EXT coupe LINK');
  assert.strictEqual(link.enabled, false, 'LinkKit désactivé par EXT');
  assert.strictEqual(await SYNCHRO.setLink(false), true);
  assert.strictEqual(ST.sync.link, false);
  assert.strictEqual(ST.sync.ext, true, 'éteindre LINK ne coupe pas EXT');
  assert.strictEqual(await SYNCHRO.setExt(false), true);
  assert.strictEqual(ST.sync.ext, false);
  assert.strictEqual(ST.sync.link, false);

  // Compatibilité de l'ancien point d'entrée.
  assert.strictEqual(await SYNCHRO.setMode('midi'), true);
  assert.strictEqual(ST.sync.ext, true);
  assert.strictEqual(await SYNCHRO.setMode('off'), true);
  assert.strictEqual(ST.sync.ext, false);
  assert.strictEqual(ST.sync.link, false);

  console.log('✓ SYNC & MIDI : EXT active MIDI, LINK et EXT exclusifs, LinkKit piloté par le gestionnaire');
})().catch((e) => { console.error(e); process.exit(1); });
