#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — Ableton Link via LinkKit (pont natif TambourNatif).
 *
 * On exécute la VRAIE interface/ui-link.js avec un faux pont natif LinkKit :
 * tempo suivi et commité seulement quand il change ici, lecture/arrêt partagés,
 * correction de phase bornée, état natif exposé, et rôle MAÎTRE/ESCLAVE.
 * Le LINK TAMBOUR local garde ses propres bancs (outils/tester-link-tambour.js) :
 * il sert de repli quand LinkKit n'est pas exposé par le pont.
 *
 * Usage : node outils/tester-link-linkkit.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'interface/ui-link.js'), 'utf8');
const swift = fs.readFileSync(path.join(ROOT, 'plugins/tambour-natif/ios/Sources/TambourNatifPlugin/TambourNatifPlugin.swift'), 'utf8');
const build = fs.readFileSync(path.join(ROOT, 'scripts/build-ipa.sh'), 'utf8');
assert.ok(swift.includes('Thread.isMainThread') && swift.includes('ABLLinkEnabledKey') && swift.includes('linkSettings'),
  'le pont LinkKit doit créer la session sur le thread principal, activer ses préférences et exposer le panneau');
assert.ok(build.includes('com.apple.developer.networking.multicast'),
  'le build doit signer l’app avec l’entitlement multicast de LinkKit');

const session = { active: true, enabled: true, connected: true, peers: 2, tempo: 120,
  beat: 0, phase: 0, playing: false, startStop: true, quantum: 4 };
const appels = { enable: [], setEnabled: [], startStop: [], tempo: [], playing: [], settings: [] };
const plugin = {
  linkEnable(o) { appels.enable.push(o); session.active = !(o && o.on === false); return Promise.resolve({ enabled: session.active, connected: true }); },
  linkSetEnabled(o) { appels.setEnabled.push(o); session.enabled = !!(o && o.on); return Promise.resolve({ enabled: session.enabled, connected: true, peers: session.peers }); },
  linkSetStartStop(o) { appels.startStop.push(o); session.startStop = !!(o && o.on); return Promise.resolve({ startStop: session.startStop }); },
  linkState() { return Promise.resolve(Object.assign({}, session)); },
  linkSetTempo(o) { appels.tempo.push(o.bpm); session.tempo = o.bpm; return Promise.resolve(); },
  linkSetPlaying(o) { appels.playing.push(o.playing); session.playing = !!o.playing; return Promise.resolve(); },
  linkSettings() { appels.settings.push(true); return Promise.resolve({ shown: true }); }
};

const log = { plays: 0, stops: 0, shifts: [] };
let audible = 0;
let maintenant = 1000;
const TB = {
  S: { bpm: 120 },
  playing: false,
  setBpm(v) { TB.S.bpm = v; },
  play() { TB.playing = true; log.plays++; },
  stop() { TB.playing = false; log.stops++; },
  transport: {
    beatAudible() { return audible; },
    shift(d) { log.shifts.push(d); }
  },
  sync: { set() {} }
};
const ST = { syncMode: 'link', syncRole: 'master' };
const CTRL = {
  fire(nom) { if (nom === 'play') TB.play(); else if (nom === 'stop') TB.stop(); },
  transportDistant(play) { if (play) TB.play(); else TB.stop(); },
  emit() {}, saveUI() {}
};
const STORE = { lireTexte() { return null; }, ecrireTexte() {} };
const window = { Capacitor: { Plugins: { TambourNatif: plugin }, isNativePlatform() { return true; } } };
const ctx = vm.createContext({
  window, console, Date, Math, JSON, Number, Object, Array, Promise,
  performance: { now: () => maintenant },
  setTimeout: () => 0, clearTimeout() {},
  STORE, ST, TB, CTRL
});
vm.runInContext(src + '\n;globalThis.__LINK = LINK;', ctx, { filename: 'ui-link.js' });

(async () => {
  const LINK = ctx.__LINK;
  assert.strictEqual(LINK.available, true, 'LinkKit doit être détecté dans le pont natif');
  assert.strictEqual(LINK.on, false, 'LINK démarre arrêté tant que la synchro ne l’a pas activé');

  // ---- MAÎTRE ----
  ST.syncRole = 'master';
  assert.strictEqual(await LINK.setEnabled(true), true, 'activation LinkKit');
  assert.strictEqual(LINK.on, true, 'LinkKit activé');
  assert.strictEqual(LINK.state.peers, 2, 'deux appareils dans la session');
  assert.strictEqual(LINK.state.master, true, 'le rôle MAÎTRE est exposé à l’interface');
  assert.strictEqual(LINK.state.masterId, '', 'un maître n’attend pas de maître');
  assert.strictEqual(appels.enable[0].on, true, 'ABLLinkSetActive(true)');
  assert.strictEqual(appels.setEnabled[0].on, true, 'interrupteur Link de LinkKit allumé');
  assert.strictEqual(appels.startStop[0].on, true, 'lecture/arrêt partagés activés');
  assert.deepStrictEqual(appels.tempo, [120], 'le tempo initial est publié une fois');
  assert.deepStrictEqual(appels.playing, [], 'aucun ordre de transport inutile au démarrage');

  // Tempo venant d'un autre appareil : suivi local, PAS de renvoi vers Link.
  maintenant += 1000;
  session.tempo = 180;
  await LINK.tick();
  assert.strictEqual(TB.S.bpm, 180, 'le tempo Link est suivi');
  assert.deepStrictEqual(appels.tempo, [120], 'le tempo reçu n’est pas ré-émis');
  assert.strictEqual(LINK.state.tempo, 180);

  // Tempo changé ici (action locale) : il part vers Link.
  TB.S.bpm = 140;
  await LINK.tick();
  assert.deepStrictEqual(appels.tempo, [120, 140], 'un changement local est publié');
  assert.strictEqual(session.tempo, 140);

  // Lecture lancée par un autre appareil : TAMBOUR démarre.
  session.playing = true;
  await LINK.tick();
  assert.strictEqual(log.plays, 1, 'le départ partagé lance la lecture');
  assert.strictEqual(TB.playing, true);
  assert.deepStrictEqual(appels.playing, [], 'le départ reçu n’est pas renvoyé');

  // Phase : la grille locale est en retard de 0,1 temps → correction bornée.
  audible = 0;
  session.phase = 0.1;
  session.beat = 0.1;
  await LINK.tick();
  assert.strictEqual(log.shifts.length, 1, 'une correction de phase est appliquée');
  assert.ok(log.shifts[0] <= 0 && log.shifts[0] >= -0.0035, 'correction de phase bornée : ' + log.shifts[0]);
  assert.strictEqual(LINK.state.beat, 0.1, 'le beat à l’heure de rendu est exposé pour l’horloge MIDI');

  // Phase alignée : zone morte, aucune correction.
  audible = 0.1;
  log.shifts.length = 0;
  await LINK.tick();
  assert.strictEqual(log.shifts.length, 0, 'aucune correction dans la zone morte');

  // Un geste local du MAÎTRE part vers la session.
  TB.playing = false;
  await LINK.tick();
  assert.deepStrictEqual(appels.playing, [false], 'l’arrêt local du maître est publié');
  assert.strictEqual(session.playing, false);

  // Départ puis arrêt venus d'un autre appareil.
  maintenant += 1000;
  session.playing = true;
  await LINK.tick();
  assert.strictEqual(TB.playing, true, 'un départ distant relance la lecture');
  assert.strictEqual(log.plays, 2, 'un seul départ distant');
  session.playing = false;
  await LINK.tick();
  assert.strictEqual(log.stops, 1, 'l’arrêt partagé arrête la lecture');

  // Extinction : le pont est remis à zéro.
  await LINK.setEnabled(false);
  assert.strictEqual(LINK.on, false, 'LinkKit éteint');
  assert.strictEqual(LINK.state.enabled, false);
  assert.strictEqual(appels.setEnabled[appels.setEnabled.length - 1].on, false, 'interrupteur Link de LinkKit éteint');
  assert.strictEqual(appels.enable[appels.enable.length - 1].on, false, 'session Link désactivée');

  // ---- ESCLAVE ----
  ST.syncRole = 'slave';
  session.tempo = 100;
  session.playing = false;
  await LINK.setEnabled(true);
  assert.strictEqual(LINK.on, true, 'LinkKit réactivé pour l’esclave');
  assert.strictEqual(LINK.state.master, false, 'l’esclave n’est pas maître');
  assert.strictEqual(LINK.state.masterId, 'ableton-link', 'l’esclave voit un maître présent');
  const envoisTempo = appels.tempo.length;
  const envoisJeu = appels.playing.length;
  assert.strictEqual(TB.S.bpm, 100, 'l’esclave reçoit le tempo de la session');

  // Un tempo local de l'esclave n'est jamais envoyé ; la session reprend la main.
  TB.S.bpm = 150;
  await LINK.tick();
  assert.strictEqual(appels.tempo.length, envoisTempo, 'l’esclave n’envoie pas son tempo local');
  assert.strictEqual(TB.S.bpm, 100, 'l’esclave suit le tempo de la session');

  // La lecture vient de la session, pas d'un geste local de l'esclave.
  const lecturesAvant = log.plays;
  session.playing = true;
  await LINK.tick();
  assert.strictEqual(TB.playing, true, 'l’esclave suit le départ de la session');
  assert.strictEqual(log.plays, lecturesAvant + 1, 'un seul départ appliqué');
  assert.strictEqual(appels.playing.length, envoisJeu, 'l’esclave n’envoie pas de départ');

  // Même un geste local ne peut pas arrêter l'esclave : la session le remet en lecture.
  TB.playing = false;
  await LINK.tick();
  assert.strictEqual(appels.playing.length, envoisJeu, 'aucun ordre local envoyé par l’esclave');
  assert.strictEqual(TB.playing, true, 'l’esclave est ramené à l’état de la session');

  // Arrêt venu de la session.
  session.playing = false;
  await LINK.tick();
  assert.strictEqual(TB.playing, false, 'l’esclave suit l’arrêt de la session');

  // Le panneau officiel LinkKit est accessible.
  assert.strictEqual(await LINK.openSettings(), true, 'ouverture du panneau LinkKit');
  assert.strictEqual(appels.settings.length, 1, 'le panneau officiel est demandé une fois');

  console.log('✓ LINK LinkKit : rôles MAÎTRE/ESCLAVE, tempo, lecture/arrêt partagés, phase bornée, beat de rendu exposé');
})().catch((e) => { console.error(e); process.exit(1); });
