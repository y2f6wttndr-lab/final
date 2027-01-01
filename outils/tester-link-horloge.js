#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — LINK TAMBOUR : position AUDIBLE du moteur (beatAudible).
 *
 * `beat()` lit ctx.currentTime, qui n'est rafraîchi que par blocs et ne tient pas compte
 * de la latence de sortie. Deux iPad aux tampons ou aux sorties différents jouent alors
 * décalés malgré un beat() identique. Ce test charge le VRAI moteur assemblé et sa
 * fonction TB.transport.beatAudible(tPerf), avec un contexte audio simulé :
 *   - currentTime quantifié (blocs de 8, 24 ms, …) ;
 *   - latence de sortie baseLatency + outputLatency variable ;
 *   - getOutputTimestamp fidèle (doit être utilisé) ou bug Safari (position de rendu,
 *     doit être rejeté au profit du filtre horloge + latence).
 *
 * Usage : node outils/tester-link-horloge.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stockage = new Map();
let horloge = 0;

const sandbox = vm.createContext({
  console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
  performance: { now: () => horloge },
  localStorage: { getItem: (k) => (stockage.has(k) ? stockage.get(k) : null), setItem: (k, v) => { stockage.set(k, String(v)); }, removeItem: (k) => { stockage.delete(k); } }
});
sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
sandbox.AudioBuffer = class { constructor(o) { this.numberOfChannels = o.numberOfChannels; this.length = o.length; this.sampleRate = o.sampleRate; this._d = new Float32Array(this.length); } copyToChannel(d) { this._d.set(d.subarray(0, this.length)); } };
sandbox.UI = { tamponInfo: null, latenceSortie: () => 0 };

const ANCRE = 'return{get S(){return S';
for (const f of ['interface/journal.js', 'interface/store.js', 'interface/outils-communs.js', 'interface/etat.js',
  'moteur/schema-params.js', 'moteur/anti-repetition.js', 'moteur/batterie.js', 'moteur/aleatoire.js', 'moteur/dnb-presets.js', 'moteur/instruments.js', 'moteur/modules.js',
  'moteur/modules/module-303.js', 'moteur/modules/module-bassline.js', 'moteur/modules/module-tts.js',
  'moteur/modules/module-echantillons.js', 'moteur/modules/module-voix.js', 'moteur/modules/module-acoustique.js',
  'moteur/moteur.js']) {
  let src = lire(f);
  if (f === 'moteur/moteur.js') {
    if (!src.includes(ANCRE)) throw new Error('ancre API du moteur introuvable');
    src = src.replace(ANCRE, 'self.__LINK_HORLOGE_TEST__={setCtx:(x)=>{ctx=x;},setPlaying:(v)=>{playing=!!v;},setMaster:(n,t)=>{master.next=n;master.tick=t;master.c0=0;},beatAudible,audioTiming,positionAudible,aud:SORTIE_AUDIBLE,lat:latenceAudio};\n' + ANCRE);
  }
  vm.runInContext(src, sandbox, { filename: f });
}
const TB = vm.runInContext('TB', sandbox), T = vm.runInContext('__LINK_HORLOGE_TEST__', sandbox);
assert.strictEqual(typeof TB.transport.beatAudible, 'function', 'TB.transport.beatAudible doit être exposé');
assert.strictEqual(typeof TB.transport.beat, 'function', 'beat() reste disponible');
const base = () => 60 / TB.S.bpm / 4;
const q = () => 4 * base();

function fauxCtx({ blockMs, baseMs, outMs, tsMode }) {
  const f = {
    sampleRate: 48000, baseLatency: baseMs / 1000, outputLatency: outMs / 1000, currentTime: 0,
    getOutputTimestamp: null
  };
  if (tsMode) f.getOutputTimestamp = () => {
    const t = horloge / 1000;
    if (tsMode === 'spec') return { contextTime: Math.max(0, t - (baseMs + outMs) / 1000), performanceTime: horloge };
    // Bug Safari constaté : contextTime est la position de RENDU, sans la latence.
    return { contextTime: t, performanceTime: horloge };
  };
  return f;
}
function attendu(baseMs, outMs) { return (horloge / 1000 - (baseMs + outMs) / 1000) / q(); }
function phase(t) { return T.beatAudible(t); }
function m(phaseB, att) { return (phaseB - att) * q() * 1000; }   // erreur en ms

function essai(nom, options, tolMs = 2) {
  const fake = fauxCtx(options);
  T.setCtx(fake); T.setPlaying(1); T.setMaster(0, 0);
  let errMax = 0;
  for (let i = 0; i < 220; i++) {
    horloge = 1000 + i * 33;
    fake.currentTime = Math.floor(horloge / options.blockMs) * options.blockMs / 1000;
    const err = m(phase(horloge), attendu(options.baseMs, options.outMs));
    if (i >= 120) errMax = Math.max(errMax, Math.abs(err));
  }
  assert.ok(errMax <= tolMs, `${nom} : erreur beatAudible ${errMax.toFixed(2)} ms (max ${tolMs} ms)`);
  console.log(`  ${nom} : erreur max ${errMax.toFixed(2)} ms, mode ${T.aud.mode}`);
  return { mode: T.aud.mode, errMax, fake };
}

// 1. Filtre performance.now()/currentTime : blocs de tailles et latences différentes.
essai('filtre · blocs 8 ms, sortie 8 ms', { blockMs: 8, baseMs: 4, outMs: 4 });
const a24 = essai('filtre · blocs 24 ms, sortie 24 ms', { blockMs: 24, baseMs: 12, outMs: 12 });
assert.strictEqual(a24.mode, 'filtre');

// 2. getOutputTimestamp conforme à la spec : il est utilisé, sans ajouter outputLatency.
const spec = essai('getOutputTimestamp fidèle', { blockMs: 8, baseMs: 4, outMs: 4, tsMode: 'spec' });
assert.strictEqual(spec.mode, 'sortie', 'un getOutputTimestamp cohérent doit être retenu');
const info = T.audioTiming(horloge);
assert.strictEqual(info.mode, 'sortie');
assert.strictEqual(info.baseLatencyMs, 4);
assert.strictEqual(info.outputLatencyMs, 4);
assert.ok(info.getOutputTimestamp && Number.isFinite(info.getOutputTimestamp.contextTime), 'le diagnostic expose getOutputTimestamp');

// 3. getOutputTimestamp buggé (position de rendu, sans latence) : rejeté, repli correct.
const bug = essai('getOutputTimestamp bug Safari → filtre', { blockMs: 8, baseMs: 4, outMs: 4, tsMode: 'bug' });
assert.strictEqual(bug.mode, 'filtre', 'le getOutputTimestamp Safari sans latence doit être écarté');
assert.ok(bug.errMax <= 2, 'le repli après rejet Safari doit rester calé');

// 4. Changement de sortie en cours de lecture (casque → haut-parleur / Bluetooth) :
//    la latence est relue à chaque appel et le beat audible suit immédiatement.
{
  const fake0 = fauxCtx({ blockMs: 8, baseMs: 4, outMs: 4 });
  T.setCtx(fake0); T.setPlaying(1); T.setMaster(0, 0);
  let errMax = 0;
  for (let i = 0; i < 140; i++) {
    horloge = 1000 + i * 33;
    fake0.currentTime = Math.floor(horloge / 8) * 8 / 1000;
    errMax = Math.max(errMax, Math.abs(m(phase(horloge), attendu(4, 4))));
  }
  // La sortie change : total 8 ms → 28 ms (baseLatency 8, outputLatency 20).
  fake0.baseLatency = 0.008; fake0.outputLatency = 0.020;
  for (let i = 140; i < 280; i++) {
    horloge = 1000 + i * 33;
    fake0.currentTime = Math.floor(horloge / 8) * 8 / 1000;
    const e = Math.abs(m(phase(horloge), attendu(8, 20)));
    errMax = Math.max(errMax, e);
  }
  assert.strictEqual(T.aud.latence.total, 0.028, 'la nouvelle latence de sortie doit être prise en compte');
  assert.ok(errMax <= 2, `changement de sortie : erreur beatAudible ${errMax.toFixed(2)} ms`);
  console.log(`  changement de sortie 8 → 28 ms : erreur max ${errMax.toFixed(2)} ms`);
}

// 5. Repli natif iOS 17 : ctx.baseLatency/outputLatency absents, UI.tamponInfo fournit
//    le tampon accordé (12 ms) et AVAudioSession.outputLatency (18 ms) = 30 ms.
{
  sandbox.UI.tamponInfo = { obtenu: 12, latenceSortieMs: 18 };
  sandbox.UI.latenceSortie = () => 0.018;
  const fake = fauxCtx({ blockMs: 8, baseMs: 0, outMs: 0 });
  T.setCtx(fake); T.setPlaying(1); T.setMaster(0, 0);
  let errMax = 0;
  for (let i = 0; i < 220; i++) {
    horloge = 1000 + i * 33;
    fake.currentTime = Math.floor(horloge / 8) * 8 / 1000;
    const e = Math.abs(m(phase(horloge), attendu(12, 18)));
    if (i >= 120) errMax = Math.max(errMax, e);
  }
  assert.ok(errMax <= 2, `repli natif iOS 17 : erreur beatAudible ${errMax.toFixed(2)} ms`);
  assert.strictEqual(Math.round(T.lat().total * 1000), 30, 'la latence native totale doit valoir 30 ms');
  console.log(`  repli natif iOS 17 (12 + 18 ms) : erreur max ${errMax.toFixed(2)} ms`);
  sandbox.UI.tamponInfo = null; sandbox.UI.latenceSortie = () => 0;
}

// 6. beat() reste la position de RENDU : il ne doit pas avoir été modifié.
{
  const fake = fauxCtx({ blockMs: 24, baseMs: 12, outMs: 12 });
  T.setCtx(fake); T.setPlaying(1); T.setMaster(0, 0);
  horloge = 4000; fake.currentTime = Math.floor(horloge / 24) * 24 / 1000;
  const rendu = TB.transport.beat(), audible = TB.transport.beatAudible(horloge);
  assert.ok(Math.abs((rendu - audible) * q() * 1000 - 24) <= 1.2,
    `beat() doit rester la position de rendu (écart avec beatAudible ≈ 24 ms : ${((rendu - audible) * q() * 1000).toFixed(2)})`);
}

// 7. Saut de currentTime en cours de lecture (interruption / reprise, iPad 6) :
//    la correspondance perf ↔ currentTime doit se ré-acquérir en quelques mesures,
//    pas rester polluée par l'ancien minimum pendant 32 mesures.
{
  const fake = fauxCtx({ blockMs: 8, baseMs: 4, outMs: 4 });
  T.setCtx(fake); T.setPlaying(1); T.setMaster(0, 0);
  const pas = (f, decalage) => {
    horloge = 1000 + i * 33;
    f.currentTime = Math.floor(horloge / 8) * 8 / 1000 + decalage;
    return Math.abs(m(phase(horloge), (horloge / 1000 + decalage - 0.008) / q()));
  };
  let i = 0;
  for (; i < 160; i++) pas(fake, 0);
  assert.strictEqual(T.aud.sauts, 0, 'aucun faux saut ne doit être détecté sur un flux stable');
  // currentTime recule de 40 ms et y reste : l'ancien minimum est trop bas de 40 ms.
  let errMax = 0;
  for (let k = 0; k < 40; k++, i++) {
    const e = pas(fake, -0.04);
    if (k >= 12) errMax = Math.max(errMax, e);   // 12 appels après le saut
  }
  assert.strictEqual(T.aud.sauts, 1, 'le saut de currentTime doit être détecté une fois');
  assert.ok(errMax <= 2, `saut de currentTime : erreur beatAudible ${errMax.toFixed(2)} ms après ré-acquisition`);
  console.log(`  saut de currentTime −40 ms : erreur max ${errMax.toFixed(2)} ms, sauts ${T.aud.sauts}`);
  // Un saut vers l'avant (currentTime plus grand d'un coup) est repris immédiatement.
  const fake2 = fauxCtx({ blockMs: 8, baseMs: 4, outMs: 4 });
  T.setCtx(fake2); T.setPlaying(1); T.setMaster(0, 0);
  i = 0;
  for (; i < 160; i++) pas(fake2, 0);
  let errAvant = 0;
  for (let k = 0; k < 20; k++, i++) {
    const e = pas(fake2, 0.04);
    if (k >= 12) errAvant = Math.max(errAvant, e);
  }
  assert.ok(errAvant <= 2, `saut de currentTime +40 ms : erreur beatAudible ${errAvant.toFixed(2)} ms`);
  assert.ok(T.aud.sauts >= 1, 'le saut vers l’avant doit être détecté');
}

// 8. Dérive lente de currentTime avec des appels espacés (sonde DÉVELOPPEUR ≈ 2/s,
//    cas de l'iPad 6) : la fenêtre ne doit pas garder un minimum vieux de 32 appels.
{
  const fake = fauxCtx({ blockMs: 8, baseMs: 4, outMs: 4 });
  T.setCtx(fake); T.setPlaying(1); T.setMaster(0, 0);
  const derive = 0.0033;   // 0,33 % : ≈ 3,3 ms/s
  let errMax = 0;
  for (let k = 0, t = 1000; k < 80; k++, t += 500) {
    horloge = t;
    fake.currentTime = (t / 1000) * (1 - derive);
    const e = Math.abs(m(phase(t), (fake.currentTime - 0.008) / q()));
    if (k >= 8) errMax = Math.max(errMax, e);
  }
  assert.ok(errMax <= 10, `dérive lente + appels espacés : erreur ${errMax.toFixed(2)} ms (max 10)`);
  console.log(`  dérive lente 3,3 ms/s, appels toutes les 500 ms : erreur max ${errMax.toFixed(2)} ms`);
}
console.log('✓ LINK TAMBOUR — position audible : blocs, latences de sortie, getOutputTimestamp et changement de sortie');
