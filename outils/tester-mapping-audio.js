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
EXT.offB = [1, 2, 3]; EXT.offI = 2; EXT.off = 12.5; EXT.rawOff = 15; EXT.anc = 1; EXT.err = [0.001]; EXT.n = 42; EXT.p0 = 1;
SA.brut = [1, 2]; SA.temps = [1, 2]; SA.i = 1; SA.off = 34.5; SA.raw = 37; SA.trace = 'x';
assert.strictEqual(ctx.__reset(), true, 'resetAudioMapping renvoie true');
assert.strictEqual(SA.off, 0, 'SORTIE.off remis à zéro');
assert.strictEqual(SA.brut.length, 0, 'fenêtre SORTIE vidée');
assert.strictEqual(SA.temps.length, 0, 'horodatages SORTIE vidés');
assert.strictEqual(SA.raw, 0, 'SORTIE.raw remis à zéro');
assert.strictEqual(SA.i, 0, 'index SORTIE remis à zéro');
assert.strictEqual(EXT.off, 0, 'EXT.off remis à zéro');
assert.strictEqual(EXT.rawOff, 0, 'EXT.rawOff remis à zéro');
assert.strictEqual(EXT.offB.length, 0, 'fenêtre EXT vidée');
assert.strictEqual(EXT.anc, 0, 'ancrage EXT réinitialisé');
assert.strictEqual(EXT.err.length, 0, 'erreurs de phase vidées');

const d = ctx.__extDiag();
assert.ok(d && d.ext && d.master && d.sortie, 'extDiag expose ext, master et sortie');
for (const k of ['off', 'rawOff', 'anc', 'n', 'p0', 'err', 'decalageMs', 'bpmE', 'offB']) {
  assert.ok(k in d.ext, 'extDiag.ext doit contenir ' + k);
}
assert.ok('off' in d.sortie && 'raw' in d.sortie && 'mode' in d.sortie && 'brut' in d.sortie, 'extDiag.sortie : off, raw, mode, brut');
assert.ok('next' in d.master && 'tick' in d.master, 'extDiag.master : next, tick');

// --- Simulation d'un saut de currentTime dans le suivi MIDI (extPulse) ---
// Le même minimum glissant sert à ramener l'horodatage MIDI sur l'horloge audio.
// Un saut durable de currentTime doit être ré-acquis en quelques impulsions au lieu
// de rester sur l'ancien offset pendant ~40 s de lissage.
{
  const t = { perf: 0, c: 0 };
  const sb = vm.createContext({
    console,
    performance: { now: () => t.perf },
    setTimeout: () => 0, clearTimeout: () => {},
    master: { next: 0, tick: 0 },
    base16: () => 0.125,
    clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
    STORE: { lireTexte: () => null },
    ctx: { currentTime: 0, baseLatency: 0.00267, sampleRate: 48000 },
    playing: 1,
    S: { bpm: 120, pat: { t: [] }, kit: { v: [] }, quant: 0 },
    applyParamsSoon: () => {}, postClk: () => {}, djShiftTransport: () => {}
  });
  vm.runInContext(`${source}\n;globalThis.__EXT2=EXT;globalThis.__EXT2PULSE=extPulse;`,
    sb, { filename: '11-transport.js' });
  const E = sb.__EXT2;
  E.on = 1; E.wait = 0; E.cont = 0; E.n = 0; E.anc = 0;
  const QUANT = 128 / 48000 * 1000;   // quantum 128 éch. à 48 kHz = 2,667 ms
  const PAS = 1000 / 48;              // F8 à 120 BPM = 20,833 ms
  const pulse = (d) => {
    t.perf += PAS;
    t.c = (Math.floor(t.perf / QUANT) * QUANT + d) / 1000;
    sb.ctx.currentTime = t.c;
    sb.__EXT2PULSE(t.perf);
    return E.off;
  };
  for (let k = 0; k < 16; k++) pulse(0);
  assert.strictEqual(E.offAcquis, 1, 'EXT.off doit être acquis après 16 impulsions');
  assert.ok(Math.abs(E.off) <= 2, `EXT.off initial ≈ 0 ms (${E.off.toFixed(2)})`);

  // Un pic isolé de 40 ms ne doit pas déclencher de ré-acquisition.
  pulse(-40);
  assert.strictEqual(E.offSauts, 0, 'un pic isolé ne doit pas être pris pour un saut');
  for (let k = 0; k < 3; k++) pulse(0);

  // Saut durable (currentTime en retard de 40 ms) : ré-acquisition rapide.
  let acquisApres = -1, perdu = false;
  for (let k = 0; k < 24; k++) {
    pulse(-40);
    if (!E.offAcquis) perdu = true;
    else if (perdu && acquisApres < 0) acquisApres = k;
  }
  assert.strictEqual(E.offSauts, 1, 'le saut durable doit être détecté une fois');
  assert.ok(acquisApres >= 0 && acquisApres <= 20, `EXT.off ré-acquis en ${acquisApres + 1} impulsions`);
  assert.ok(Math.abs(E.off - 40) <= 2, `EXT.off après saut ≈ 40 ms (${E.off.toFixed(2)})`);
  console.log(`  extPulse : saut de currentTime −40 ms, ré-acquisition en ${acquisApres + 1} impulsions, off ${E.off.toFixed(2)} ms`);
}

// --- Dérive lente + dent de scie de currentTime (iPad 6) : le suivi EXT ne doit ni
//     déclencher de fausses ré-acquisitions ni décrocher du minimum de l'horloge.
{
  const t = { perf: 100000, c: 0 };
  const sb = vm.createContext({
    console,
    performance: { now: () => t.perf },
    setTimeout: () => 0, clearTimeout: () => {},
    master: { next: 0, tick: 0 },
    base16: () => 0.125,
    clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
    STORE: { lireTexte: () => null },
    ctx: { currentTime: 0, baseLatency: 0.00267, sampleRate: 48000 },
    playing: 1,
    S: { bpm: 120, pat: { t: [] }, kit: { v: [] }, quant: 0 },
    applyParamsSoon: () => {}, postClk: () => {}, djShiftTransport: () => {}
  });
  vm.runInContext(`${source}\n;globalThis.__EXT3=EXT;globalThis.__EXT3PULSE=extPulse;`,
    sb, { filename: '11-transport.js' });
  const E = sb.__EXT3;
  E.on = 1; E.wait = 0; E.cont = 0; E.n = 0; E.anc = 0;
  const PAS = 1000 / 48, P = 20, OFFSET = 3000, derive = 0.0044;
  let ecartMax = 0;
  for (let k = 0; k < 48 * 60; k++) {
    t.perf += PAS;
    const c = Math.floor((t.perf * (1 - derive)) / P) * P - OFFSET;
    t.c = c / 1000;
    sb.ctx.currentTime = t.c;
    sb.__EXT3PULSE(t.perf);
    if (k > 200 && E.offAcquis) {
      const raw = t.perf - t.c * 1000;
      ecartMax = Math.max(ecartMax, raw - E.off);
    }
  }
  assert.strictEqual(E.offSauts, 0, 'dérive + dent de scie : aucune fausse ré-acquisition EXT');
  assert.ok(ecartMax <= 25, `écart raw-off max ${ecartMax.toFixed(1)} ms (max 25)`);
  console.log(`  extPulse : dérive 4,4 ms/s + dent de scie 20 ms, 60 s : 0 saut, écart max ${ecartMax.toFixed(1)} ms`);
}

console.log('✓ mapping audio : extDiag (EXT/SORTIE/master) et resetAudioMapping (recalage perf ↔ currentTime)');
