#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — SYNCHRO MIDI : le choix de la synchro active MIDI.
 *
 * Un ancien « MIDI OFF » (tambour5.midi = non) laissait SYNCHRO MIDI réglé mais
 * aucune horloge ne partait ni n'arrivait. Ce banc vérifie que le mode MIDI et
 * le changement de rôle réactivent MIDI et le mémorisent.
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
const midi = {
  actif: false, rafraichir: 0, clockAppels: [], coupes: 0,
  async setEnabled(on) { activations++; this.actif = !!on; return true; },
  rafraichirSuivi() { this.rafraichir++; },
  clockOutRefresh(slave) { this.clockAppels.push(!!slave); },
  couperSuivi() { this.coupes++; }
};
const ST = { syncMode: 'off', syncRole: 'master', clockIn: 0, clockOut: 0 };
const TB = {
  S: { bpm: 120 }, playing: false,
  ext: { follow() {}, tempoMaitre() {} },
  sync: { set() {}, tempoMaitre() {} },
  transport: { beat: () => null, beatAudible: () => null, shift() {} },
  setBpm() {}
};
const STORE = {
  lireTexte: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
  ecrireTexte: (k, v) => { store[k] = String(v); }
};
const ctx = vm.createContext({
  console,
  performance: { now: () => 0 },
  setTimeout: () => 0, clearTimeout() {},
  document: { hidden: false, addEventListener() {} },
  window: {},
  ST, TB, MIDI: midi, STORE,
  CTRL: { saveUI() {}, emit() {} }
});
vm.runInContext(src + '\n;globalThis.__SYNCHRO = SYNCHRO;', ctx, { filename: 'ui-link.js' });

(async () => {
  const SYNCHRO = ctx.__SYNCHRO;
  ST.syncMode = 'off'; ST.syncRole = 'master';
  midi.actif = false; activations = 0; store['tambour5.midi'] = 'non';

  // MIDI était éteint : choisir SYNCHRO MIDI doit l'activer et le mémoriser.
  const ok = await SYNCHRO.setMode('midi');
  assert.strictEqual(ok, true, 'SYNCHRO MIDI doit s’activer');
  assert.strictEqual(midi.actif, true, 'MIDI doit être activé par le choix de SYNCHRO MIDI');
  assert.strictEqual(activations, 1, 'MIDI.setEnabled(true) doit être appelé');
  assert.strictEqual(store['tambour5.midi'], 'oui', 'le réglage MIDI doit être mémorisé');
  assert.strictEqual(ST.syncMode, 'midi');
  assert.strictEqual(ST.clockOut, 1, 'le rôle MAÎTRE émet l’horloge');
  assert.strictEqual(ST.clockIn, 0);
  assert.ok(midi.rafraichir >= 1, 'le suivi est rafraîchi');
  assert.ok(midi.clockAppels.includes(false), 'l’émission est réarmée');

  // Changer de rôle avec MIDI déjà actif ne réactive pas MIDI.
  activations = 0; midi.clockAppels.length = 0;
  assert.strictEqual(await SYNCHRO.setRole('slave'), true, 'passage en ESCLAVE');
  assert.strictEqual(activations, 0, 'MIDI déjà actif : aucune réactivation');
  assert.strictEqual(ST.clockIn, 1, 'l’ESCLAVE reçoit');
  assert.strictEqual(ST.clockOut, 0, 'l’ESCLAVE n’émet pas');
  assert.ok(midi.clockAppels.includes(true), 'le suivi est réarmé');

  // MIDI a été éteint à la main : changer de rôle le rallume encore.
  midi.actif = false; activations = 0; store['tambour5.midi'] = 'non';
  assert.strictEqual(await SYNCHRO.setRole('master'), true, 'passage en MAÎTRE');
  assert.strictEqual(activations, 1, 'un changement de rôle en SYNCHRO MIDI réactive MIDI');
  assert.strictEqual(midi.actif, true);
  assert.strictEqual(store['tambour5.midi'], 'oui');
  assert.strictEqual(ST.clockOut, 1);

  console.log('✓ SYNCHRO MIDI : MIDI est activé et mémorisé par le mode et par le rôle');
})().catch((e) => { console.error(e); process.exit(1); });
