#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — LINK TAMBOUR : la phase que le SON joue vraiment.
 *
 * Les autres essais LINK lisent `TB.transport.beat()`, c.-à-d. l'ancre du transport.
 * Or le moteur programme les pas à l'avance (fenêtre 160 ms) : un pas déjà confié à
 * l'AudioContext garde son heure même si la grille est décalée ensuite. Un verrou peut
 * donc paraître à zéro sur `beat()` alors que les événements prévus 100 ms plus tard
 * sont encore à l'ancienne phase.
 *
 * Ici le transport simulé est celui du moteur : chaque pas de seize est daté quand il
 * est programmé, puis reste figé. On compare les heures des pas RÉELLEMENT programmés
 * pour les deux iPad, avec latence Wi-Fi, gigue, pont Capacitor et changement de tempo.
 *
 * Usage : node outils/tester-link-audio.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const sourceLink = fs.readFileSync(path.join(ROOT, 'interface/ui-link.js'), 'utf8');
const clock = { now: 1000 };
const devices = [];
let LATENCE = 0, GIGUE = 0, PONT = 0, graine = 0x5eed1234;
const alea = () => { graine = (graine * 1664525 + 1013904223) >>> 0; return graine / 4294967296; };
function avancerTout(ms) {
  const fin = clock.now + ms;
  while (clock.now < fin) {
    clock.now = Math.min(fin, clock.now + 1);
    for (const d of devices) d.tickSched(clock.now);
  }
}

function creerIPad(id, { bpm = 142, horloge = 0, look = 0.16, schedMs = 21.333, blockMs = 0, latenceMs = 0 } = {}) {
  const d = { id, on: false, inbox: new Map(), pending: [], storage: new Map(), events: [], shifts: [], bpm, blockMs, latenceMs };
  const box = { bpm, playing: false };
  let next = 0, tick = 0, nextSched = Infinity;
  const base = () => 60 / box.bpm / 4;   // durée d'un pas de seize en secondes
  // Le temps de rendu CONTINU avance avec performance.now(). `ctx.currentTime` n'est
  // rafraîchi que par blocs de `blockMs` : il retarde en moyenne d'un demi-bloc.
  const tRendu = () => clock.now / 1000;
  const tCtx = () => blockMs > 0 ? Math.floor(clock.now / blockMs) * blockMs / 1000 : tRendu();
  const beatA = (c) => (c - (next - tick * base())) / (4 * base());
  function begin(t0) { next = t0; tick = 0; d.events = []; box.playing = true; }
  function schedule() {
    // Comme schedTo() : on date tout pas qui entre dans la fenêtre de 160 ms. Cette date
    // est ensuite FIGÉE dans le graphe audio ; un shift ultérieur ne la déplace plus.
    const hz = tCtx() + look;
    while (next < hz) { d.events.push({ tick, at: next }); tick++; next += base(); }
  }
  const transport = {
    beat: () => (box.playing ? beatA(tCtx()) : null),
    // Position AUDIBLE à l'instant performance tPerf : le son entendu a été rendu
    // latenceMs plus tôt. (Modèle idéal pour vérifier le branchement de ui-link.js.)
    beatAudible: (tPerf) => (box.playing ? beatA(tPerf / 1000 - latenceMs / 1000) : null),
    shift: (dt) => { if (!box.playing || !dt) return; next += dt; d.shifts.push(dt); },
  };
  d.tickSched = (now) => { if (box.playing && now >= nextSched) { nextSched = now + schedMs; schedule(); } };
  d.pressPlay = () => { begin((clock.now + 80) / 1000); nextSched = clock.now + schedMs; schedule(); };

  const store = { lireTexte: (k) => (d.storage.has(k) ? d.storage.get(k) : null), ecrireTexte: (k, v) => { d.storage.set(k, String(v)); } };
  const TB = { S: box, get playing() { return box.playing; }, setBpm(v) { box.bpm = Math.max(20, Math.min(420, +v || 0)); },
    transport, sync: { set: (nom, on) => { d.syncLink = (nom === 'link') ? !!on : d.syncLink; } } };
  const CTRL = { fire(action) {
    if (action === 'play') d.pressPlay();
    else if (action === 'stop') box.playing = false;
  } };
  const natif = {
    localLinkStart: async () => { d.on = true; return { id }; },
    localLinkStop: async () => {
      d.on = false;
      for (const o of devices) { o.inbox.delete(id); o.pending = o.pending.filter((r) => r.from !== id); }
      d.inbox.clear(); d.pending.length = 0;
      return { ok: true };
    },
    localLinkSend: async ({ m }) => {
      if (!d.on) return;
      const message = JSON.parse(m); message.id = id; message.v = 1;
      if (PONT) avancerTout(PONT / 2);
      for (const o of devices) if (o !== d && o.on) {
        const delai = Math.max(0, LATENCE + (GIGUE ? (alea() * 2 - 1) * GIGUE : 0));
        o.pending.push({ from: id, message: JSON.parse(JSON.stringify(message)), at: clock.now + delai });
      }
      if (PONT) avancerTout(PONT / 2);
    },
    localLinkPoll: async () => {
      if (!d.on) return { id, running: false, error: '', peers: [] };
      if (PONT) avancerTout(PONT / 2);
      for (let i = 0; i < d.pending.length;) {
        const rec = d.pending[i];
        if (rec.at <= clock.now) { d.inbox.set(rec.from, { message: rec.message, at: rec.at }); d.pending.splice(i, 1); }
        else i++;
      }
      const peers = [];
      for (const [pid, rec] of d.inbox) {
        const age = clock.now - rec.at;
        if (age > 2000) { d.inbox.delete(pid); continue; }
        peers.push(Object.assign({}, rec.message, { _ageMs: age }));
      }
      if (PONT) avancerTout(PONT / 2);
      return { id, running: true, error: '', peers };
    },
  };
  const window = { Capacitor: { Plugins: { TambourNatif: natif } } };
  const bac = { window, STORE: store, TB, CTRL, performance: { timeOrigin: 1700000000000 - 1000 + horloge, now: () => clock.now }, setTimeout: () => 1, clearTimeout: () => {}, console };
  vm.createContext(bac);
  vm.runInContext(`${sourceLink}\n;globalThis.LINK = LINK;`, bac, { filename: 'ui-link.js' });
  Object.assign(d, { box, LINK: bac.LINK, TB, natif });
  devices.push(d);
  return d;
}

async function tourner(ms, n = 1) {
  for (let i = 0; i < n; i++) { avancerTout(ms); for (const d of devices) await d.LINK.tick(); }
}
function ecartsAudibles(A, B) {
  const ea = new Map(A.events.map((e) => [e.tick, e.at])), eb = new Map(B.events.map((e) => [e.tick, e.at]));
  const out = [];
  for (const [t, at] of ea) if (eb.has(t)) out.push({ tick: t, ms: (eb.get(t) + B.latenceMs / 1000 - at - A.latenceMs / 1000) * 1000 });
  return out.sort((x, y) => x.tick - y.tick);
}
const maxAbs = (a) => a.reduce((m, x) => Math.max(m, Math.abs(x.ms)), 0);

async function departEnLecture(lat, gigue, pont, extra = {}) {
  for (const d of devices) await d.LINK.setEnabled(false);
  devices.length = 0; clock.now = 1000; graine = 0x5eed1234;
  LATENCE = lat; GIGUE = gigue; PONT = pont;
  const A = creerIPad('a1a1a1a1-1111-4000-8000-000000000001', Object.assign({ bpm: 142, horloge: 0 }, extra.A || {}));
  const B = creerIPad('b2b2b2b2-2222-4000-8000-000000000002', Object.assign({ bpm: 142, horloge: 43 }, extra.B || {}));
  await Promise.all(devices.map((d) => d.LINK.activate()));
  await tourner(33, 10);   // échanges RTT avant le départ
  await Promise.all(devices.map((d) => d.LINK.setStartStop(true)));
  await tourner(33, 2);
  A.pressPlay();
  return { A, B };
}

(async () => {
  // 1. 25 ms de Wi-Fi : l'ancien modèle à 3 ms fixes laissait 22 ms d'écart AUDIBLE.
  {
    const { A, B } = await departEnLecture(25, 0, 0);
    await tourner(33, 95);
    const e = ecartsAudibles(A, B).slice(-30);
    assert.ok(e.length >= 25, 'assez de pas programmés pour mesurer la phase audible');
    const m = maxAbs(e);
    console.log(`  25 ms de Wi-Fi → écart audible max ${m.toFixed(2)} ms sur ${e.length} pas`);
    assert.ok(m < 2.5, `phase AUDIBLE à 25 ms de latence : écart ${m.toFixed(2)} ms`);
  }

  // 2. Conditions difficiles : 70 ms de Wi-Fi, gigue ±5 ms, pont Capacitor 8 ms.
  {
    const { A, B } = await departEnLecture(70, 5, 8);
    await tourner(33, 110);
    const e = ecartsAudibles(A, B).slice(-30);
    assert.ok(e.length >= 25, 'assez de pas programmés pour mesurer la phase audible');
    const m = maxAbs(e);
    console.log(`  70 ms + gigue ±5 ms + pont 8 ms → écart audible max ${m.toFixed(2)} ms sur ${e.length} pas`);
    assert.ok(m < 4, `phase AUDIBLE dégradée : écart ${m.toFixed(2)} ms`);
  }

  // 3. Changement de tempo pendant la lecture. Un setBpm déplace la formule de beat()
  //    (l'ancre est réévaluée avec la nouvelle durée de pas). L'ancien verrou croyait à
  //    un écart de 50 ms et le rattrapait par shifts pendant ~0,5 s. La référence épouse
  //    maintenant la phase réelle : seul le tout premier pas post-changement peut avoir
  //    le décalage d'un tick de propagation, les suivants sont calés.
  {
    const { A, B } = await departEnLecture(20, 0, 0);
    await tourner(33, 45);
    const tickChange = Math.max(...A.events.map((e) => e.tick)) + 1;
    A.TB.setBpm(100);
    await tourner(33, 65);
    const apres = ecartsAudibles(A, B).filter((e) => e.tick >= tickChange);
    assert.ok(apres.length >= 15, 'assez de pas après le changement de tempo');
    // Les deux ou trois premiers pas peuvent avoir été datés avant que le changement de
    // tempo ne traverse le pont : c'est la propagation d'un tick, pas un décalage qui
    // s'installe. On exige que la suite soit calée immédiatement.
    const suite = maxAbs(apres.slice(3));
    console.log(`  tempo 142→100 en lecture → après 3 pas de propagation, écart max ${suite.toFixed(2)} ms sur ${apres.length - 3} pas`);
    assert.ok(suite < 4, `phase AUDIBLE après changement de tempo : ${suite.toFixed(2)} ms`);
    for (const e of apres.slice(3)) assert.ok(Math.abs(e.ms) < 4, `pas ${e.tick} décalé de ${e.ms.toFixed(2)} ms`);
  }

  // 4. Horloges AUDIBLES : currentTime quantifié par blocs de tailles différentes
  //    (8 ms / 24 ms) et latences de sortie différentes (8 ms / 24 ms). Le beat() rendu
  //    ne suffit pas : il faut comparer ce qui sort des haut-parleurs.
  {
    const { A, B } = await departEnLecture(20, 0, 0,
      { A: { blockMs: 8, latenceMs: 8 }, B: { blockMs: 24, latenceMs: 24 } });
    await tourner(33, 95);
    const e = ecartsAudibles(A, B).slice(-30);
    const m = maxAbs(e);
    console.log(`  blocs 8/24 ms + sorties 8/24 ms → écart audible max ${m.toFixed(2)} ms sur ${e.length} pas`);
    assert.ok(m < 3, `phase AUDIBLE avec blocs et sorties différents : écart ${m.toFixed(2)} ms`);
  }

  LATENCE = 0; GIGUE = 0; PONT = 0;
  console.log('✓ LINK TAMBOUR — phase AUDIBLE : pas programmés à l’avance, 70 ms de Wi-Fi, gigue, pont et temps réel');
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
