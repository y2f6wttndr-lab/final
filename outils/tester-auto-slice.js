#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR — tests du mode AUTO-SLICE (LOAD · DÉCOUPER › PAR ATTAQUES).
 * Charge le vrai module ÉCHANTILLONS dans un contexte VM, sans navigateur.
 *
 * Usage : node outils/tester-auto-slice.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stockage = new Map();
const ctx = vm.createContext({
  console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
  performance: { now: () => Date.now() },
  localStorage: { getItem: (k) => (stockage.has(k) ? stockage.get(k) : null), setItem: (k, v) => stockage.set(k, String(v)), removeItem: (k) => stockage.delete(k) }
});
ctx.window = ctx; ctx.self = ctx;
ctx.AudioBuffer = class {
  constructor(o) {
    this.numberOfChannels = o.numberOfChannels; this.length = o.length; this.sampleRate = o.sampleRate;
    this._ch = Array.from({ length: o.numberOfChannels }, () => new Float32Array(o.length));
  }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(c) { return this._ch[c]; }
  copyToChannel(d, c) { this._ch[c].set(d.subarray(0, this.length)); }
  copyFromChannel(d, c, s = 0) { d.set(this._ch[c].subarray(s, s + d.length)); }
};
for (const f of ['interface/journal.js', 'interface/store.js', 'interface/outils-communs.js', 'interface/etat.js',
  'moteur/schema-params.js', 'moteur/modules.js', 'moteur/modules/module-echantillons.js']) {
  vm.runInContext(lire(f), ctx, { filename: f });
}
const SMP = vm.runInContext('SMP', ctx);
const SR = 44100;

function mk(chans) { return SMP.mkBuf(chans.map((x) => (x instanceof Float32Array ? x : Float32Array.from(x))), SR); }
function source(buf) { return { zones: [{ n: 'TEST', smp: 0, s0: 0, e0: buf.length, a: 0, b: 1 }], samples: [{ n: 'TEST', buf }] }; }
function cuts(buf, opts, max = 64) { return Array.from(SMP.autoCuts(source(buf), 0, max, opts)); }
let destN = 0;
async function destination() { return SMP.padsNew('AUTO-SLICE TEST ' + (++destN)); }
function peak(buf) { let p = 0; for (let c = 0; c < buf.numberOfChannels; c++) for (const v of buf.getChannelData(c)) { const a = Math.abs(v); if (a > p) p = a; } return p; }
function mean(buf) { let s = 0, n = 0; for (let c = 0; c < buf.numberOfChannels; c++) for (const v of buf.getChannelData(c)) { s += v; n++; } return s / n; }
function rng(seed) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

(async () => {
  /* 0. API : paramètres par défaut et options exposées. */
  const D = SMP.autoSlice.defaults;
  assert.strictEqual(D.threshold, 1.5); assert.strictEqual(D.noise_floor, 2.0); assert.strictEqual(D.window_size, 1024);
  assert.strictEqual(D.max_snap_ms, 5.0); assert.strictEqual(D.min_slice_ms, 30.0); assert.strictEqual(D.fade_ms, 3.0);
  assert.strictEqual(D.normalize, true); assert.strictEqual(D.remove_dc, true);
  assert.strictEqual(SMP.autoSlice.options({ window_size: 1000 }).window_size, 1024, 'fenêtre arrondie à la puissance de 2 supérieure');
  assert.strictEqual(SMP.autoSlice.options({ threshold: 99 }).threshold, 5, 'paramètres bornés');

  /* 1. Sinus 440 Hz, 1 s, sans transitoire : 1 tranche, fondu aux bords, moyenne nulle, pic −1 dBFS. */
  {
    const n = SR, d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / SR);
    const buf = mk([d]), dst = await destination();
    const nb = await SMP.padSliceTo(source(buf), 0, 'attaques', 64, dst, 0, [], true);
    assert.strictEqual(nb, 1, 'sinus continu : une seule tranche');
    assert.strictEqual(dst.samples.length, 1);
    const z = dst.zones[0], out = dst.samples[z.smp].buf, y = out.getChannelData(0);
    assert.strictEqual(z.smp >= 0 && z.s0 === 0 && z.e0 === out.length, true);
    assert.ok(Math.abs(y[0]) < 1e-6 && Math.abs(y[y.length - 1]) < 1e-6, 'fade Hamming : bords à zéro');
    assert.ok(Math.abs(mean(out)) < 1e-6, 'DC retiré : moyenne ≈ 0');
    assert.ok(Math.abs(peak(out) - 0.8912509381) < 1e-5, 'pic normalisé à −1 dBFS');
  }

  /* 2. 8 claps espacés de 500 ms : 8 tranches, chacune à ±1 ms de son attaque. */
  {
    const times = Array.from({ length: 8 }, (_, k) => 0.5 + 0.5 * k), dur = 4.3, n = Math.round(SR * dur), d = new Float32Array(n), rnd = rng(7);
    for (const t of times) { const a = Math.round(t * SR); for (let i = 0; i < Math.round(SR * 0.03); i++) d[a + i] += (rnd() * 2 - 1) * Math.exp(-i / (SR * 0.006)) * 0.6; }
    const buf = mk([d]), cs = cuts(buf);
    assert.strictEqual(cs.length, 8, '8 claps → 8 coupes');
    for (let k = 0; k < 8; k++) assert.ok(Math.abs(cs[k] / SR - times[k]) <= 0.001, 'clap ' + (k + 1) + ' à ±1 ms : écart ' + ((cs[k] / SR - times[k]) * 1000).toFixed(2) + ' ms');
    const dst = await destination();
    const nb = await SMP.padSliceTo(source(buf), 0, 'attaques', 64, dst, 0, [], true);
    assert.strictEqual(nb, 8, '8 pads remplis');
    assert.strictEqual(dst.zones.filter((z) => z.smp >= 0).length, 8, 'aucune case résiduelle');
    for (const z of dst.zones.filter((z) => z.smp >= 0)) assert.ok(Math.abs(peak(dst.samples[z.smp].buf) - 0.8912509381) < 1e-4, 'chaque tranche normalisée');
  }

  /* 2 bis. La découpe égale (GRILLE) reste une vue partagée et se répartit sur les 4 banques. */
  {
    const n = SR / 5, d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = 0.4 * Math.sin(2 * Math.PI * 330 * i / SR);
    const buf = mk([d]), dst = await destination(), suite = [];
    for (let k = 0; k < 3; k++) suite.push(await destination());
    const nb = await SMP.padSliceTo(source(buf), 0, 'grille', 64, dst, 0, suite, true);
    assert.strictEqual(nb, 64, 'GRILLE 64 → 64 tranches');
    for (const Bk of [dst, ...suite]) assert.strictEqual(Bk.zones.filter((z) => z.smp >= 0).length, 16, '16 tranches par banque');
    const S0 = dst.samples[dst.zones[0].smp];
    for (const Bk of suite) assert.strictEqual(Bk.samples[Bk.zones[0].smp], S0, 'GRILLE : même son partagé par référence');
  }

  /* 3. Silence 2 s + clap : 1 seule tranche, pas de tranche de silence, pas de crash. */
  {
    const n = Math.round(SR * 2.3), d = new Float32Array(n), rnd = rng(11), a = Math.round(2.0 * SR);
    for (let i = 0; i < Math.round(SR * 0.03); i++) d[a + i] += (rnd() * 2 - 1) * Math.exp(-i / (SR * 0.006)) * 0.6;
    const buf = mk([d]), cs = cuts(buf);
    assert.strictEqual(cs.length, 1, 'un clap isolé = une coupe');
    assert.ok(Math.abs(cs[0] / SR - 2.0) <= 0.001, 'coupe au clap, pas sur le silence de tête');
    const dst = await destination();
    assert.strictEqual(await SMP.padSliceTo(source(buf), 0, 'attaques', 64, dst, 0, [], true), 1, 'une seule tranche');
  }

  /* 4. Offset DC +500 mV : remove_dc → moyenne ≈ 0 (et bords toujours à zéro). */
  {
    const n = Math.round(SR * 0.3), d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = 0.5 + 0.25 * Math.sin(2 * Math.PI * 220 * i / SR);
    const out = SMP.autoSlice.buffer([d], SR, 0, n, {});
    const y = out.getChannelData(0);
    assert.ok(Math.abs(mean(out)) < 1e-6, 'moyenne après retrait du DC : ' + mean(out));
    assert.ok(Math.abs(y[0]) < 1e-6 && Math.abs(y[y.length - 1]) < 1e-6, 'fondu aux deux bords');
    assert.ok(Math.abs(peak(out) - 0.8912509381) < 1e-5, 'pic à −1 dBFS');
    const sans = SMP.autoSlice.buffer([d], SR, 0, n, { remove_dc: false, normalize: false, fade_ms: 0 }).getChannelData(0);
    assert.ok(mean(SMP.autoSlice.buffer([d], SR, 0, n, { remove_dc: false, normalize: false, fade_ms: 0 })) > 0.25, 'sans remove_dc, le DC reste');
    assert.ok(sans.length === n);
  }

  /* 5. 200 transitoires/s : pas de crash, au plus 64 tranches, toutes assez longues (fusion). */
  {
    const n = Math.round(SR * 0.5), d = new Float32Array(n), rnd = rng(31), step = SR / 200;
    for (let k = 0; k < 100; k++) { const a = Math.round(k * step); for (let i = 0; i < 90; i++) d[a + i] += (rnd() * 2 - 1) * Math.exp(-i / 18) * 0.5; }
    const buf = mk([d]), t0 = Date.now(), cs = cuts(buf);
    assert.ok(cs.length >= 1 && cs.length <= 64, '200/s : ' + cs.length + ' tranches après fusion');
    let prev = 0; for (const c of cs) { if (c !== cs[0]) assert.ok(c - prev >= Math.round(SR * 0.03), 'tranches fusionnées ≥ 30 ms'); prev = c; }
    const dst = await destination();
    const nb = await SMP.padSliceTo(source(buf), 0, 'attaques', 64, dst, 0, [], true);
    assert.ok(nb >= 1 && nb <= 64, 'découpe réelle sans crash');
    assert.ok(Date.now() - t0 < 4000, 'analyse 0,5 s restée rapide');
  }

  /* 6. Stéréo, zero-crossings décalés d'un échantillon : la coupe suit le canal le plus fort. */
  {
    const n = Math.round(SR * 0.6), L = new Float32Array(n), R = new Float32Array(n), t0 = Math.round(0.25 * SR), w = 2 * Math.PI * 1000 / SR, ph = 0.7;
    for (let i = 0; i < n; i++) { const t = i - t0; L[i] = t >= 0 ? 0.8 * Math.sin(w * t + ph) : 0; R[i] = t >= 1 ? 0.15 * Math.sin(w * (t - 1) + ph) : 0; }
    const buf = mk([L, R]), cs = cuts(buf);
    assert.strictEqual(cs.length, 1, 'un seul burst stéréo = une coupe');
    const c = cs[0];
    const estZero = (ch) => (ch[c] === 0) || (ch[c - 1] === 0) || ((ch[c - 1] < 0) !== (ch[c] < 0));
    assert.ok(estZero(L), 'la coupe est un zero-crossing du canal gauche (le plus fort)');
    assert.ok(!estZero(R), 'elle ne suit pas le zero-crossing du canal droit (décalé et plus faible)');
    const auto = SMP.autoSlice.options({});
    assert.ok(Math.abs(c - t0) <= Math.round(SR * (auto.max_snap_ms / 1000 + 0.002)), 'coupe proche de l’attaque');
  }

  console.log('✓ tests auto-slice : API, sinus, 8 claps, silence+clap, DC, 200/s, stéréo zero-crossing');
})().catch((e) => { console.error(e); process.exit(1); });
