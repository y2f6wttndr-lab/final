#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR — profil Mackie étendu du nouveau pupitre Pi.
 * Vérifie le codec SysEx et le rejeu dans le décodeur TAMBOUR (NET.recv) sans appareil réel.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'interface/ui-mackie-ext.js'), 'utf8');
const appels = [];
const NET = { recv(data, x) { appels.push({ data: Array.from(data), x }); return true; } };
const ctx = vm.createContext({ NET, console });
vm.runInContext(src, ctx, { filename: 'interface/ui-mackie-ext.js' });
const M = vm.runInContext('MACKIE_EXT', ctx);
assert.deepStrictEqual(Array.from(M.ID), [0x7D, 0x54, 0x4D, 0x43, 0x31]);

const frame = (nom, valeur) => Uint8Array.from([0xF0, ...M.ID, ...Array.from(Buffer.from(nom, 'ascii')), 0x3D, ...Array.from(Buffer.from(String(valeur), 'ascii')), 0xF7]);
for (const [nom, v] of [['p:0:fx.lo', 8192], ['fx:mst.vol', 13106], ['miroir:songs', 16383], ['mpk:60', 12900], ['playstop', 0], ['cut:7', 16383], ['a'.repeat(96), 1]]) {
  const t = frame(nom, v);
  const d = M.decoder(t);
  assert(d && d.nom === nom && d.valeur === v, 'décodage ' + nom);
  assert(t.every((x) => x >= 0 && x <= 0xF7), 'trame 7 bits');
}
for (const mauvais of [
  [0xF0, 0x7D, 0x54, 0x4D, 0x43, 0x32, 0x61, 0x3D, 0x31, 0xF7],   // signature TMC2
  [0xF0, ...M.ID, 0x61, 0x3D, 0x31],                                  // pas de F7
  [0xF0, ...M.ID, 0x61, 0x3D, 0x31, 0x46, 0xF7],                     // valeur hexadécimale
  [0xF0, ...M.ID, 0x61, 0x3D, 0x31, 0x36, 0x33, 0x38, 0x34, 0xF7],   // 16384 hors limite
  [0xF0, ...M.ID, 0x61, 0x61, 0x31, 0xF7],                            // pas de séparateur
  [0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7]                               // SysEx universel étranger
]) assert.strictEqual(M.decoder(Uint8Array.from(mauvais)), null);
assert.strictEqual(M.recv(Uint8Array.from([0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7]), {}), false);
assert.strictEqual(appels.length, 0, 'un SysEx étranger ne doit pas toucher NET');

appels.length = 0;
const x = { phys: 'ipad-essai' };
assert.strictEqual(M.recv(frame('p:0:fx.lo', 8192), x), true);
const attendu = [[0xBE, 99, 0], [0xBE, 98, 1]];
for (const ch of 'p:0:fx.lo') attendu.push([0xBE, 102, ch.charCodeAt(0)]);
attendu.push([0xBE, 103, 0], [0xBE, 99, 0], [0xBE, 98, 1], [0xBE, 6, 64], [0xBE, 38, 0]);
assert.deepStrictEqual(appels.map((a) => a.data), attendu, 'le décodage doit rejouer exactement la commande nommée');
assert(appels.every((a) => a.x === x), 'la source MIDI doit être conservée pour les réponses miroir');

appels.length = 0;
M.recv(frame('playstop', 0), x);
assert.strictEqual(appels.length, 'playstop'.length + 7, 'action : annonce + valeur 0');
assert.deepStrictEqual(appels[appels.length - 2].data, [0xBE, 6, 0]);
assert.deepStrictEqual(appels[appels.length - 1].data, [0xBE, 38, 0]);

// Le vrai chemin d’entrée MIDI doit appeler MACKIE_EXT avant le rejet des messages système.
const midi = fs.readFileSync(path.join(ROOT, 'interface/midi.js'), 'utf8');
assert.ok(midi.includes("if (s === 0xF0) { if (pIn.remote && typeof MACKIE_EXT !== 'undefined' && MACKIE_EXT.recv(data, x)) return; }"),
  'midi.js doit remettre le SysEx Mackie étendu au décodeur avant de l’ignorer');
assert.ok(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').includes('<script src="interface/ui-mackie-ext.js"></script>'), 'ui-mackie-ext.js doit être chargé');
console.log('✓ Mackie étendu : codec SysEx, trames invalides, rejeu nommé et source conservée');
