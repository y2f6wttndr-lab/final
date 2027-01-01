#!/usr/bin/env node
'use strict';
/**
 * Pont MIDI iOS TAMBOUR — deux SMC-Mixer distincts portent le même nom.
 * Le catalogue natif doit fournir deux identifiants distincts (même uniqueID :
 * suffixe #2) ; le pont doit ouvrir les deux sources et garder chaque message
 * et chaque retour de voyants sur son boîtier.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'midi-ios.js'), 'utf8');
const swift = fs.readFileSync(path.join(ROOT, 'plugins/capacitor-midi-device/ios/Plugin/CapacitorMIDIDevicePlugin.swift'), 'utf8');
const ecouteurs = {};
const ouverts = [];
const envois = [];
const sources = [
  { id: 'coremidi-100', name: 'SMC-Mixer', uniqueId: 100, index: 0 },
  { id: 'coremidi-100#2', name: 'SMC-Mixer', uniqueId: 100, index: 1 }
];
const destinations = [
  { id: 'coremidi-200', name: 'SMC-Mixer', uniqueId: 200, index: 0 },
  { id: 'coremidi-200#2', name: 'SMC-Mixer', uniqueId: 200, index: 1 }
];
const plugin = {
  addListener(nom, fn) { ecouteurs[nom] = fn; return Promise.resolve({ remove() { return Promise.resolve(); } }); },
  listMIDIDevices() { return Promise.resolve({ value: sources.map((p) => p.name), sources, destinations }); },
  listMIDIPorts() { return Promise.resolve({ sources, destinations }); },
  initConnectionListener() { return Promise.resolve(); },
  openDevice(o) { ouverts.push(o.sourceId); return Promise.resolve({ sourceId: o.sourceId }); },
  sendMIDIMessage(o) { envois.push(o); return Promise.resolve(); }
};
const navigator = {};
const window = { Capacitor: { isNativePlatform() { return true; }, Plugins: { CapacitorMIDIDevice: plugin }, PluginHeaders: [] } };
const ctx = vm.createContext({ window, navigator, console, Date, performance: { now: () => Date.now() }, setTimeout, clearTimeout, Promise, Uint8Array, Map });
vm.runInContext(src, ctx, { filename: 'midi-ios.js' });

(async () => {
  assert.ok(swift.includes('endpointIdsByKind') && swift.includes('while used.contains(candidate)')
    && swift.includes('candidate = "\\(baseId)#\\(rank)"'),
    'le catalogue natif doit suffixer les uniqueID en double et garder l’identifiant par endpoint');

  const access = await navigator.requestMIDIAccess();
  await new Promise((r) => setTimeout(r, 20));
  const entrees = Array.from(access.inputs.values());
  assert.strictEqual(entrees.length, 2, 'deux SMC-Mixer de même nom donnent deux entrées');
  assert.notStrictEqual(entrees[0].id, entrees[1].id, 'les identifiants de port sont uniques');
  const recus = [[], []];
  entrees.forEach((p, i) => { p.onmidimessage = (ev) => recus[i].push(Array.from(ev.data)); });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepStrictEqual(ouverts.slice().sort(), ['coremidi-100', 'coremidi-100#2'], 'les deux sources natives sont ouvertes');

  const ev = (sourceId, data) => ecouteurs.MIDI_MSG_EVENT({ type: 'SystemMessage', data, sourceId });
  ev('coremidi-100', [0xB0, 16, 1]);
  ev('coremidi-100#2', [0xB0, 16, 65]);
  assert.deepStrictEqual(recus, [[[0xB0, 16, 1]], [[0xB0, 16, 65]]], 'chaque message reste sur son SMC');
  ev('coremidi-100#2', [0x90, 60, 100]);
  assert.deepStrictEqual(recus[0], [[0xB0, 16, 1]], 'le second SMC ne pilote pas le premier');

  const sorties = Array.from(access.outputs.values());
  assert.strictEqual(sorties.length, 2, 'deux sorties distinctes');
  sorties[0].send([0x90, 60, 0]);
  sorties[1].send([0x90, 60, 0]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepStrictEqual(envois.map((e) => e.destinationId), ['coremidi-200', 'coremidi-200#2'], 'chaque sortie vise son SMC');
  console.log('✓ pont MIDI iOS : deux SMC-Mixer de même nom restent deux entrées/sorties distinctes');
})().catch((e) => { console.error(e); process.exit(1); });
