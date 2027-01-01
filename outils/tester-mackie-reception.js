#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR — réception Mackie de bout en bout : Pi (profil Mackie étendu TMC1) + deux SMC-Mixer.
 *
 * Le pont iOS simulé présente TROIS sources CoreMIDI (session réseau du Pi, deux SMC-Mixer
 * qui annoncent le même nom et le même uniqueID). On charge le vrai interface/midi.js, le vrai
 * interface/ui-reseau.js et le vrai interface/ui-mackie-ext.js, puis on injecte les événements
 * natifs : le SysEx du Pi doit exécuter la commande TAMBOUR, et chaque SMC doit piloter SA page,
 * sans qu'aucun message ne soit perdu ni attribué à l'autre appareil.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const ecouteurs = {};
const ouverts = [];
const sources = [
  { id: 'coremidi-900', name: 'iPad', uniqueId: 900, index: 0 },
  { id: 'coremidi-100', name: 'SMC-Mixer', uniqueId: 100, index: 1 },
  { id: 'coremidi-100#2', name: 'SMC-Mixer', uniqueId: 100, index: 2 }
];
const destinations = [
  { id: 'coremidi-901', name: 'iPad', uniqueId: 901, index: 0 },
  { id: 'coremidi-200', name: 'SMC-Mixer', uniqueId: 200, index: 1 },
  { id: 'coremidi-200#2', name: 'SMC-Mixer', uniqueId: 200, index: 2 }
];
const plugin = {
  addListener(nom, fn) { ecouteurs[nom] = fn; return Promise.resolve({ remove() { return Promise.resolve(); } }); },
  listMIDIDevices() { return Promise.resolve({ value: sources.map((p) => p.name), sources, destinations }); },
  listMIDIPorts() { return Promise.resolve({ sources, destinations }); },
  initConnectionListener() { return Promise.resolve(); },
  openDevice(o) { ouverts.push(o.sourceId); return Promise.resolve({ sourceId: o.sourceId }); },
  sendMIDIMessage() { return Promise.resolve(); }
};
const log = { ctrl: [], pages: [] };
const PAGES = {
  cur: () => 'mix', D: { mix: 1 }, LIST: ['mix'], name: () => 'MIX', customNav: null,
  faderId: (page, n) => 'lvl:' + n, vpot: () => null,
  button: (page, n, on, key) => { log.pages.push([page, n, on, key]); },
  nav: (page, nm, on, key) => { log.pages.push([page, nm, on, key]); }, push() {},
  leds: () => new Map(), modeOn: () => false, navLed: () => false, customHandles: () => false, go() {},
  vpotInfo: () => null, step: () => {}
};
const ctx = {
  console, Date, performance: { now: () => Date.now() },
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
  requestAnimationFrame: (f) => setTimeout(f, 0),
  Uint8Array, Map, Promise, Object,
  TBX: { clamp: (x, a, b) => (x < a ? a : x > b ? b : x) },
  ST: {
    ctrls: {}, smcNames: {}, smcProfile: true, autoSmc: false, ledMode: 'notes', ledHold: 150,
    flash: [0, 0, 0, 0, 0, 0, 0, 0], smc: 'ecran', sel: 0, syncMode: 'off', clockIn: 0, shift: 0, listeners: []
  },
  TB: {
    S: { bpm: 120, midi: { mode: 0, target: 0, drumCh: 10, pbr: 2, vcurve: 1, zone: 0, zb: 36 }, pat: { t: [] }, kit: { v: [] } },
    playing: false, ctx: { currentTime: 0, state: 'running', resume: () => Promise.resolve() }, transport: { beat: () => null },
    noteOn() {}, noteOff() {}, hit() {}, ctl() {}, allOff() {}, commit() {}, save() {},
    pfx: { on: [], name: () => '' }, sync: { set() {} },
    ext: { follow() {}, pulse() {}, start() {}, cont() {}, stop() {}, spp() {} }, bank: {}
  },
  CTRL: {
    resolve(id) {
      if (/^sel:\d+$/.test(id)) return { kind: 'act', name: 'sel', arg: id.split(':')[1] };
      if (id === 'p:0:fx.lo') return { kind: 'p', i: 0, key: 'fx.lo' };
      return null;
    },
    isAction(id) { return /^sel:\d+$/.test(id); },
    meta(id) { return id === 'p:0:fx.lo' ? { type: 'lin', min: 0, max: 1, lbl: 'x' } : null; },
    get01() { return 0; }, set01(id, x, src) { log.ctrl.push(['set', id, x, src]); },
    fire(id, on) { log.ctrl.push(['fire', id, on]); },
    step() {}, emit() {}, saveSoon() {}, text: () => '', ext() {}, label: (x) => x
  },
  PARAMS: { count: () => 0 }, PAGES, UI: { toast() {} }, DJMIDI: undefined
};
ctx.window = ctx; ctx.globalThis = ctx; ctx.navigator = {};
ctx.window.Capacitor = { isNativePlatform() { return true; }, Plugins: { CapacitorMIDIDevice: plugin }, PluginHeaders: [] };
const C = vm.createContext(ctx);
for (const f of ['midi-ios.js', 'interface/midi.js', 'interface/ui-reseau.js', 'interface/ui-mackie-ext.js'])
  vm.runInContext(lire(f), C, { filename: f });
const MIDI = vm.runInContext('MIDI', C);

(async () => {
  const access = await ctx.navigator.requestMIDIAccess();
  await new Promise((r) => setTimeout(r, 20));
  await MIDI.setEnabled(true);
  await new Promise((r) => setTimeout(r, 40));

  const entrees = Array.from(access.inputs.values());
  assert.strictEqual(entrees.length, 3, 'Pi + deux SMC-Mixer donnent trois entrées distinctes');
  assert.strictEqual(new Set(entrees.map((p) => p.id)).size, 3, 'les identifiants des trois entrées sont uniques');
  assert.deepStrictEqual(ouverts.slice().sort(), ['coremidi-100', 'coremidi-100#2', 'coremidi-900'], 'les trois sources natives sont ouvertes ensemble');
  const devs = MIDI.devices;
  assert.strictEqual(devs.length, 3, 'l’application voit trois appareils MIDI');
  const smcs = Array.from(devs.filter((d) => d.smc).map((d) => d.key)).sort();
  assert.deepStrictEqual(smcs, ['smc-mixer', 'smc-mixer #2'], 'les deux SMC-Mixer sont deux appareils Mackie distincts');
  assert.strictEqual(MIDI.smcSeen, true, 'le profil SMC-Mixer est reconnu');

  const ev = (sourceId, data) => ecouteurs.MIDI_MSG_EVENT({ type: 'SystemMessage', data, sourceId });
  const sysex = (nom, val) => [0xF0, 0x7D, 0x54, 0x4D, 0x43, 0x31, ...Array.from(Buffer.from(nom, 'ascii')), 0x3D, ...Array.from(Buffer.from(String(val), 'ascii')), 0xF7];

  // Le Pi (session réseau) parle le profil Mackie étendu : ses SysEx doivent exécuter les commandes.
  log.ctrl.length = 0;
  ev('coremidi-900', [0xB0, 16, 1]);          // premier battement de la table fixe : verrouille la source
  ev('coremidi-900', sysex('sel:5', 1));
  ev('coremidi-900', sysex('p:0:fx.lo', 8192));
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(log.ctrl.some((c) => c[0] === 'fire' && c[1] === 'sel:5' && c[2] === true), 'le SysEx Mackie étendu du Pi déclenche l’action (sel:5)');
  const reglage = log.ctrl.find((c) => c[0] === 'set' && c[1] === 'p:0:fx.lo');
  assert.ok(reglage && Math.abs(reglage[2] - 0.5) < 0.001, 'le SysEx Mackie étendu du Pi règle la valeur (p:0:fx.lo = 8192/16383)');
  assert.strictEqual(reglage[3], 'net', 'la commande garde son chemin réseau habituel');

  // Les deux SMC-Mixer parlent le Mackie standard : chacun déclenche SA page, pas celle de l'autre.
  log.pages.length = 0;
  ev('coremidi-100', [0x90, 8, 127]); ev('coremidi-100', [0x80, 8, 0]);
  ev('coremidi-100#2', [0x90, 9, 127]); ev('coremidi-100#2', [0x80, 9, 0]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepStrictEqual(log.pages, [
    ['mix', 8, true, 'smc-mixer'], ['mix', 8, false, 'smc-mixer'],
    ['mix', 9, true, 'smc-mixer #2'], ['mix', 9, false, 'smc-mixer #2']
  ], 'les boutons Mackie des deux SMC arrivent sur leurs appareils respectifs');

  const apres = MIDI.devices;
  assert.strictEqual(apres.find((d) => d.key === 'ipad').rxN, 3, 'les trois messages du Pi sont comptés sur l’iPad réseau');
  assert.strictEqual(apres.find((d) => d.key === 'smc-mixer').rxN, 2, 'les deux messages du premier SMC sont comptés sur lui');
  assert.strictEqual(apres.find((d) => d.key === 'smc-mixer #2').rxN, 2, 'les deux messages du second SMC sont comptés sur lui');
  assert.ok(apres.every((d) => d.ins === 1), 'chaque appareil garde son unique entrée ouverte');

  console.log('✓ Mackie étendu + SMC-Mixer : Pi, SMC 1 et SMC 2 reçus ensemble, sans perte ni confusion');
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
