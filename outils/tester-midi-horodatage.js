#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — pont MIDI iOS : l'horodatage Web MIDI est confié à CoreMIDI.
 *
 * Le pont récent expose midiTiming({timestamped:true}) et accepte delayMs : l'envoi
 * est remis tout de suite au natif avec la date cible, sans setTimeout JS. L'ancien
 * pont (sans midiTiming) garde le repli setTimeout, vérifié par les bancs existants.
 *
 * Usage : node outils/tester-midi-horodatage.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'midi-ios.js'), 'utf8');
const swift = fs.readFileSync(path.join(ROOT,
  'plugins/capacitor-midi-device/ios/Plugin/CapacitorMIDIDevicePlugin.swift'), 'utf8');

let maintenant = 5000;
const envois = [];
const plugin = {
  midiTiming() { return Promise.resolve({ timestamped: true }); },
  addListener() { return Promise.resolve({ remove() { return Promise.resolve(); } }); },
  listMIDIDevices() { return Promise.resolve({ value: ['Réseau iPad 1', 'SMC-Mixer'] }); },
  initConnectionListener() { return Promise.resolve(); },
  openDevice() { return Promise.resolve(); },
  sendMIDIMessage(o) { envois.push(o); return Promise.resolve(); }
};
const navigator = {};
const window = {
  Capacitor: { isNativePlatform() { return true; }, Plugins: { CapacitorMIDIDevice: plugin }, PluginHeaders: [] }
};
const ctx = vm.createContext({
  window, navigator, console, Date,
  performance: { now: () => maintenant },
  setTimeout, clearTimeout, Promise, Uint8Array, Map
});
vm.runInContext(src, ctx, { filename: 'midi-ios.js' });

(async () => {
  const access = await navigator.requestMIDIAccess();
  await new Promise((r) => setTimeout(r, 15));
  const sorties = Array.from(access.outputs.values());
  const sortie = sorties.find((p) => p.name === 'Réseau iPad 1');
  assert(sortie, 'la sortie réseau doit être exposée par le pont');

  // F8 programmé 50 ms plus tard : le natif reçoit la date TOUT DE SUITE.
  envois.length = 0;
  sortie.send([0xF8], maintenant + 50);
  await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(envois.length, 1, 'l’envoi doit être confié immédiatement à CoreMIDI (pas de timer JS)');
  assert.ok(envois[0].delayMs > 48 && envois[0].delayMs <= 50.01,
    'retard transmis ≈ 50 ms : ' + envois[0].delayMs);
  assert.deepStrictEqual(Array.from(envois[0].data), [0xF8], 'octets F8 transmis');
  assert.strictEqual(envois[0].destinationId, sortie._nativeId, 'destination native conservée');

  // Envoi immédiat : aucun retard transmis.
  envois.length = 0;
  sortie.send([0xFA], maintenant);
  await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(envois.length, 1);
  assert.ok(!envois[0].delayMs || envois[0].delayMs <= 0, 'envoi immédiat sans retard');

  // Le code natif programme bien l'horodatage CoreMIDI, et expose la détection.
  assert.ok(swift.includes('CAPPluginMethod(name: "midiTiming"'), 'méthode midiTiming enregistrée');
  assert.ok(swift.includes('call.getDouble("delayMs")'), 'delayMs lu côté natif');
  assert.ok(swift.includes('mach_absolute_time() + ticks'), 'date CoreMIDI = maintenant + retard');
  assert.ok(swift.includes('MIDIPacketListAdd(&packetList, MemoryLayout<MIDIPacketList>.size, packet, horodatage'),
    'horodatage passé à MIDIPacketListAdd');

  console.log('✓ pont MIDI iOS : F8 daté remis à CoreMIDI (delayMs), sans timer JS dans le chemin');
})().catch((e) => { console.error(e); process.exit(1); });
