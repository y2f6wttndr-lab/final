#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — mapping perf ↔ currentTime : diagnostic et recalage.
 *
 * Le suiveur MIDI et la position audible reposent sur un minimum glissant de
 * `performance.now() − ctx.currentTime×1000`. Un saut de currentTime (reprise,
 * interruption, changement de route) peut polluer ce minimum 40–80 ms.
 *
 * On vérifie ici, sur le fragment 11-transport.js réel :
 *  - `extDiag()` expose l'état EXT (off, ancrage, n, p0, erreur, décalage),
 *    le master (next/tick) et SORTIE (off, mode, fenêtre) ;
 *  - `resetAudioMapping()` vide les deux fenêtres et l'ancrage, sans attendre
 *    l'expiration des 32 mesures ;
 *  - l'API publique du transport expose bien les deux fonctions.
 *
 * Usage : node outils/tester-mapping-audio.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'sources/moteur/11-transport.js'), 'utf8');
const api = fs.readFileSync(path.join(ROOT, 'sources/moteur/33-api-publique.js'), 'utf8');

assert.ok(/extDiag,resetAudioMapping/.test(api), 'l’API publique du transport doit exposer extDiag et resetAudioMapping');

const ctx = vm.createContext({
  console,
  performance: { now: () => 0 },
  setTimeout: () => 0,
  clearTimeout: () => {},
  master: { next: 0, tick: 0 },
  base16: () => 0.125,
  clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
  STORE: { lireTexte: () => null }
});
vm.runInContext(`${source}\n;globalThis.__EXT=EXT; globalThis.__SA=SORTIE_AUDIBLE; globalThis.__reset=resetAudioMapping; globalThis.__extDiag=extDiag;`,
  ctx, { filename: '11-transport.js' });
const EXT = ctx.__EXT, SA = ctx.__SA;

assert.strictEqual(typeof ctx.__reset, 'function', 'resetAudioMapping accessible');
assert.strictEqual(typeof ctx.__extDiag, 'function', 'extDiag accessible');

// Fenêtres polluées, ancrage posé : le recalage doit tout remettre à zéro.
EXT.offB = [1, 2, 3]; EXT.offI = 2; EXT.off = 12.5; EXT.anc = 1; EXT.err = [0.001]; EXT.n = 42; EXT.p0 = 1;
SA.brut = [1, 2]; SA.i = 1; SA.off = 34.5; SA.trace = 'x';
assert.strictEqual(ctx.__reset(), true, 'resetAudioMapping renvoie true');
assert.strictEqual(SA.off, 0, 'SORTIE.off remis à zéro');
assert.strictEqual(SA.brut.length, 0, 'fenêtre SORTIE vidée');
assert.strictEqual(SA.i, 0, 'index SORTIE remis à zéro');
assert.strictEqual(EXT.off, 0, 'EXT.off remis à zéro');
assert.strictEqual(EXT.offB.length, 0, 'fenêtre EXT vidée');
assert.strictEqual(EXT.anc, 0, 'ancrage EXT réinitialisé');
assert.strictEqual(EXT.err.length, 0, 'erreurs de phase vidées');

const d = ctx.__extDiag();
assert.ok(d && d.ext && d.master && d.sortie, 'extDiag expose ext, master et sortie');
for (const k of ['off', 'anc', 'n', 'p0', 'err', 'decalageMs', 'bpmE', 'offB']) {
  assert.ok(k in d.ext, 'extDiag.ext doit contenir ' + k);
}
assert.ok('off' in d.sortie && 'mode' in d.sortie && 'brut' in d.sortie, 'extDiag.sortie : off, mode, brut');
assert.ok('next' in d.master && 'tick' in d.master, 'extDiag.master : next, tick');

console.log('✓ mapping audio : extDiag (EXT/SORTIE/master) et resetAudioMapping (recalage perf ↔ currentTime)');
