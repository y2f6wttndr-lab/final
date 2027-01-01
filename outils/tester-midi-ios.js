#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — pont MIDI iOS (midi-ios.js).
 *
 * CoreMIDI remet parfois plusieurs messages dans un même paquet, notamment
 * l'horloge (F8) avec le START (FA) ou le STOP (FC). Web MIDI, lui, délivre un
 * message par événement. Ce test vérifie que le pont découpe bien le paquet :
 * sans ce découpage, midi.js ne voyait que le premier F8 et le transport ne
 * démarrait ni ne s'arrêtait.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'midi-ios.js'), 'utf8');

const ecouteurs = {};
const journal = { ouverts: 0 };
const plugin = {
  addListener(nom, fn) { ecouteurs[nom] = fn; return Promise.resolve({ remove() { return Promise.resolve(); } }); },
  listMIDIDevices() { return Promise.resolve({ value: ['Réseau iPad 1', 'SMC-Mixer'] }); },
  initConnectionListener() { return Promise.resolve(); },
  openDevice() { journal.ouverts++; return Promise.resolve(); },
  sendMIDIMessage() { return Promise.resolve(); }
};
const navigator = {};
const window = {
  Capacitor: {
    isNativePlatform() { return true; },
    Plugins: { CapacitorMIDIDevice: plugin },
    PluginHeaders: []
  }
};
const ctx = vm.createContext({
  window, navigator, console, Date,
  performance: { now: () => Date.now() },
  setTimeout, clearTimeout, Promise, Uint8Array, Map
});
vm.runInContext(src, ctx, { filename: 'midi-ios.js' });

(async () => {
  const access = await navigator.requestMIDIAccess();
  await new Promise((r) => setTimeout(r, 10));
  const entrees = Array.from(access.inputs.values());
  const entree = entrees.find((p) => p.name === 'Réseau iPad 1');
  assert(entree, 'l’entrée réseau doit être exposée par le pont');
  const recus = [];
  entree.onmidimessage = (ev) => recus.push(Array.from(ev.data));
  await new Promise((r) => setTimeout(r, 10));
  assert(journal.ouverts >= 1, 'l’entrée réseau doit être ouverte chez CoreMIDI');
  assert.strictEqual(typeof ecouteurs.MIDI_MSG_EVENT, 'function', 'le pont doit écouter MIDI_MSG_EVENT');

  const envoyer = (octets) => ecouteurs.MIDI_MSG_EVENT({ type: 'SystemMessage', data: octets });

  envoyer([0xF8, 0xF8, 0xFA, 0xF8]);
  assert.deepStrictEqual(recus, [[0xF8], [0xF8], [0xFA], [0xF8]],
    'START mêlé aux impulsions d’horloge : chaque message doit être délivré séparément');

  recus.length = 0;
  envoyer([0xF8, 0xFC]);
  assert.deepStrictEqual(recus, [[0xF8], [0xFC]],
    'STOP mêlé à l’horloge : le FC ne doit pas être avalé par le F8');

  recus.length = 0;
  envoyer([0x90, 60, 100, 64, 100]);
  assert.deepStrictEqual(recus, [[0x90, 60, 100], [0x90, 64, 100]],
    'plusieurs notes collées, avec running status, doivent être séparées');

  recus.length = 0;
  envoyer([0x90, 0xF8, 62]);
  envoyer([110]);
  assert.deepStrictEqual(recus, [[0xF8], [0x90, 62, 110]],
    'une impulsion intercalée et un message à cheval sur deux paquets restent lisibles');

  recus.length = 0;
  envoyer([0xC0, 5, 0xF8]);
  assert.deepStrictEqual(recus, [[0xC0, 5], [0xF8]], 'un message à un octet de données est reconnu');

  recus.length = 0;
  envoyer([0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7, 0xFA]);
  assert.deepStrictEqual(recus, [[0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7], [0xFA]],
    'un SysEx complet est transmis à l’application sans emporter le message suivant');

  recus.length = 0;
  envoyer([0xF0, 0x7D, 0x54, 0xF8]);
  envoyer([0x4D, 0x43, 0x31, 0xF7, 0x90, 60, 100]);
  assert.deepStrictEqual(recus, [[0xF8], [0xF0, 0x7D, 0x54, 0x4D, 0x43, 0x31, 0xF7], [0x90, 60, 100]],
    'un SysEx à cheval sur deux paquets, avec horloge intercalée, est recollé avant la note suivante');

  // Les paquets CoreMIDI longs dépassent 256 octets : le pont doit conserver
  // tous les octets, même lorsque la fin du SysEx partage son paquet avec une note.
  const corpsLong = Array.from({ length: 600 }, (_, i) => (i % 127) + 1);
  const sysExLong = [0xF0, ...corpsLong, 0xF7];
  recus.length = 0;
  envoyer(sysExLong.slice(0, 300));
  envoyer(sysExLong.slice(300));
  assert.deepStrictEqual(recus, [sysExLong],
    'un SysEx de plus de 256 octets, coupé entre deux paquets, doit arriver entier');

  recus.length = 0;
  envoyer(sysExLong.slice(0, 300));
  envoyer([...sysExLong.slice(300), 0x90, 36, 100]);
  assert.deepStrictEqual(recus, [sysExLong, [0x90, 36, 100]],
    'la note qui suit un long SysEx dans le même paquet ne doit pas être avalée');

  ctx.window.TambourMIDI.reinitialiserCompteurs();
  envoyer([0x90, 36, 100, 0x90, 38, 100]);
  envoyer([0x80, 36, 0, 0x90, 38, 0]);
  assert.deepStrictEqual(
    { ...ctx.window.TambourMIDI.compteurs },
    { paquets: 2, noteOn: 2, noteOff: 2, sysex: 0, autres: 0 },
    'les compteurs doivent séparer les note-on, les note-off et un note-on de vélocité nulle'
  );

  console.log('✓ pont MIDI iOS : paquets découpés, START/STOP livrés avec l’horloge');
})().catch((e) => { console.error(e); process.exit(1); });
