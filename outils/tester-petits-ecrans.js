#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — les paramètres des 8 petits écrans se règlent à la molette et au doigt.
 *
 * Charge interface/ui-base.js dans un contexte VM avec un faux contrôleur continu/discret :
 *   - molette : 2 % par cran (0,5 % avec Maj) ; une valeur pour une liste ou un entier ;
 *   - séquenceur (cible « sq ») : un cran = un pas ;
 *   - glisser tactile vertical : réglage proportionnel ; relâcher termine le geste ;
 *   - l'appui simple reste possible même sans réglage (tapEmpty), et le double tap remet par défaut ;
 *   - le câblage de l'écran 8 PISTES passe bien par PAGES.vpotInfo et non plus par un simple appui.
 * Usage : node outils/tester-petits-ecrans.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function elementFactice() {
  const ecouteurs = new Map();
  const classes = new Set();
  return {
    _tip: null,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c)
    },
    addEventListener(type, fn) {
      if (!ecouteurs.has(type)) ecouteurs.set(type, []);
      ecouteurs.get(type).push(fn);
    },
    setPointerCapture() {},
    hasPointerCapture() { return false; },
    envoyer(type, e) {
      for (const fn of [...(ecouteurs.get(type) || [])]) fn(e);
    }
  };
}

function evenement(type, p) {
  return Object.assign({
    preventDefault() {}, stopPropagation() {},
    button: 0, pointerId: 7, pointerType: 'touch', clientX: 100, clientY: 200, shiftKey: false
  }, p || {});
}

/* ---------- le faux contrôleur : quelques cibles des petits écrans ---------- */
const valeurs = { 'cut:0': 0.5, 'algo:0': 0, 'bpm': 0.4, 'sq:0': 0.2 };
const metas = {
  'cut:0': { type: 'lin' },
  'algo:0': { type: 'enum', opts: ['A', 'B', 'C', 'D', 'E'] },
  'bpm': { type: 'int', min: 40, max: 240 },
  'sq:0': { type: 'lin' }
};
const kinds = { 'cut:0': 'p', 'algo:0': 'p', 'bpm': 'g', 'sq:0': 'sq' };
const journal = { set01: [], step: [], reset: [], gestureEnd: 0 };
const CTRL = {
  resolve: (id) => (id in valeurs ? { kind: kinds[id] || 'p' } : null),
  meta: (id) => metas[id] || null,
  get01: (id) => (id in valeurs ? valeurs[id] : 0),
  set01: (id, x) => { if (!(id in valeurs)) return; valeurs[id] = x; journal.set01.push([id, x]); },
  step: (id, dir) => { if (!(id in valeurs)) return; valeurs[id] += dir * 0.1; journal.step.push([id, dir]); },
  reset: (id) => { journal.reset.push(id); if (id in valeurs) valeurs[id] = 0; },
  label: (id) => id,
  gestureEnd: () => { journal.gestureEnd++; },
  isAction: () => false
};
const PARAMS = {
  count: (m) => (m.type === 'enum' ? (m.vals ? m.vals.length : m.opts.length) : m.max - m.min + 1)
};
const context = vm.createContext({
  console,
  performance: { now: () => 1000 },
  setTimeout: () => 0, clearTimeout() {},
  window: { Capacitor: null, addEventListener() {}, requestAnimationFrame() {}, cancelAnimationFrame() {} },
  document: { addEventListener() {}, getElementById: () => null, documentElement: { classList: { add() {}, toggle() {} } }, body: { classList: { toggle() {} } } },
  TB: { eco: { on: false } },
  TBX: { clamp: (x, a = 0, b = 1) => Math.max(a, Math.min(b, x)) },
  ST: { learnMode: false }, CTRL, PARAMS, MIDI: { learnStart() {} }
});
vm.runInContext(lire('interface/ui-base.js'), context, { filename: 'interface/ui-base.js' });
const UI = vm.runInContext('UI', context);

/* ---------- molette : continu, fin, liste, entier, séquenceur ---------- */
{
  const el = elementFactice();
  let prevent = 0;
  UI.drag(el, () => 'cut:0', { range: 150, axis: 'y' });
  el.envoyer('wheel', evenement('wheel', { deltaY: -100, preventDefault() { prevent++; } }));
  assert.strictEqual(valeurs['cut:0'], 0.52, 'un cran de molette = +2 % de la course');
  assert.strictEqual(prevent, 1, 'la molette sur le réglage ne fait pas défiler la page');
  el.envoyer('wheel', evenement('wheel', { deltaY: 100, shiftKey: true }));
  assert.strictEqual(valeurs['cut:0'], 0.515, 'Maj + molette = pas fin de 0,5 %');
  assert.strictEqual(journal.gestureEnd, 2, 'chaque cran termine le geste (sauvegarde différée)');

  const elAlgo = elementFactice();
  UI.drag(elAlgo, () => 'algo:0', { range: 150 });
  elAlgo.envoyer('wheel', evenement('wheel', { deltaY: -100 }));
  assert.strictEqual(valeurs['algo:0'], 0.25, 'une liste (MODE/ALGO) avance d’une valeur par cran, même si 2 % est sous son seuil');

  const elBpm = elementFactice();
  UI.drag(elBpm, () => 'bpm', { range: 150 });
  elBpm.envoyer('wheel', evenement('wheel', { deltaY: -100 }));
  assert.strictEqual(valeurs['bpm'], 0.405, 'un entier (TEMPO) avance d’une valeur : 1/200 de course = 1 BPM');

  const elSq = elementFactice();
  UI.drag(elSq, () => 'sq:0', { range: 150 });
  const avantSq = valeurs['sq:0'];
  elSq.envoyer('wheel', evenement('wheel', { deltaY: -100 }));
  assert.deepStrictEqual(journal.step[journal.step.length - 1], ['sq:0', 1], 'un réglage du séquenceur avance d’un vrai pas');
  assert.strictEqual(valeurs['sq:0'], avantSq + 0.1);
}

/* ---------- tactile : glisser vertical + relâcher ---------- */
{
  valeurs['cut:0'] = 0.5;
  const el = elementFactice();
  let gestesAvant = journal.gestureEnd;
  UI.drag(el, () => 'cut:0', { range: 150, axis: 'y' });
  el.envoyer('pointerdown', evenement('pointerdown', { pointerId: 11, clientY: 200 }));
  assert.ok(el.classList.contains('touch'), 'le halo .touch suit le doigt');
  el.envoyer('pointermove', evenement('pointermove', { pointerId: 11, clientY: 196 }));
  assert.strictEqual(valeurs['cut:0'], 0.5, 'sous 5 px, le geste n’a pas encore commencé');
  el.envoyer('pointermove', evenement('pointermove', { pointerId: 11, clientY: 170 }));
  assert.ok(Math.abs(valeurs['cut:0'] - (0.5 + 26 / 150)) < 1e-12, 'glisser vers le haut règle proportionnellement (150 px = course entière)');
  el.envoyer('pointerup', evenement('pointerup', { pointerId: 11, clientY: 170 }));
  assert.strictEqual(el.classList.contains('touch'), false, 'le halo se retire au relâcher');
  assert.strictEqual(journal.gestureEnd, gestesAvant + 1, 'le relâcher termine le geste');

  // Maj pendant le glisser = fin ; le deuxième doigt aussi (comportement commun des réglages)
  valeurs['cut:0'] = 0.5;
  el.envoyer('pointerdown', evenement('pointerdown', { pointerId: 12, clientY: 200 }));
  el.envoyer('pointermove', evenement('pointermove', { pointerId: 12, clientY: 170, shiftKey: true }));
  assert.ok(valeurs['cut:0'] < 0.53, 'Maj pendant le glisser = réglage fin');
  el.envoyer('pointerup', evenement('pointerup', { pointerId: 12, clientY: 170 }));

  // le glisser ne déclenche pas le tap de sélection
  let taps = 0;
  const el2 = elementFactice();
  UI.drag(el2, () => null, { range: 150, tapEmpty: true, tap: () => { taps++; } });
  el2.envoyer('pointerdown', evenement('pointerdown', { pointerId: 21, clientY: 200 }));
  el2.envoyer('pointermove', evenement('pointermove', { pointerId: 21, clientY: 170 }));
  el2.envoyer('pointerup', evenement('pointerup', { pointerId: 21, clientY: 170 }));
  assert.strictEqual(taps, 0, 'un glisser sur un écran vide ne déclenche pas l’appui simple');
}

/* ---------- tapEmpty : un écran sans réglage (séquenceur vide) reste un bouton ---------- */
{
  let taps = 0;
  const el = elementFactice();
  UI.drag(el, () => null, { range: 150, tapEmpty: true, tap: () => { taps++; } });
  el.envoyer('pointerdown', evenement('pointerdown', { pointerId: 31 }));
  el.envoyer('pointerup', evenement('pointerup', { pointerId: 31 }));
  assert.strictEqual(taps, 1, 'sans cible, tapEmpty garde l’appui simple (sélectionner la piste)');
  const elSans = elementFactice();
  let tapsSans = 0;
  UI.drag(elSans, () => null, { range: 150, tap: () => { tapsSans++; } });
  elSans.envoyer('pointerdown', evenement('pointerdown', { pointerId: 32 }));
  elSans.envoyer('pointerup', evenement('pointerup', { pointerId: 32 }));
  assert.strictEqual(tapsSans, 0, 'sans tapEmpty, une cible absente ne change rien (comportement d’origine)');
}

/* ---------- double tap sur un réglage = valeur par défaut (comme les autres molettes) ---------- */
{
  valeurs['cut:0'] = 0.7;
  const el = elementFactice();
  let taps = 0;
  UI.drag(el, () => 'cut:0', { range: 150, tap: () => { taps++; } });
  const p = { pointerId: 41 };
  el.envoyer('pointerdown', evenement('pointerdown', p));
  el.envoyer('pointerup', evenement('pointerup', p));
  assert.strictEqual(taps, 1, 'premier appui simple : le tap du petit écran (choisir la piste)');
  el.envoyer('pointerdown', evenement('pointerdown', p));
  el.envoyer('pointerup', evenement('pointerup', p));
  assert.ok(journal.reset.includes('cut:0'), 'double tap : remise à la valeur par défaut');
}

/* ---------- câblage dans l’écran 8 PISTES : petit écran -> PAGES.vpotInfo, drag + tapEmpty ---------- */
const tranches = lire('sources/ui/ui-pistes/03-sons-tranches.js');
const assemble = lire('interface/ui-pistes.js');
const unique = lire('tambour-batterie.html');
for (const [nom, src] of [['source', tranches], ['assemblée', assemble], ['fichier unique', unique]]) {
  assert.ok(src.includes('drag(oled, () => { const pi = PAGES.vpotInfo(PAGES.cur(), i); return pi && pi.id; }'),
    nom + ' : le petit écran doit régler la cible PAGES.vpotInfo de la page en cours');
  assert.ok(src.includes('tapEmpty: true') && src.includes('CTRL.fire(\'sel:\' + i)'),
    nom + ' : l’appui simple sélectionne toujours la piste');
  assert.ok(!src.includes("press(oled, { tap: () => { CTRL.fire('sel:' + i)"),
    nom + ' : l’ancien appui simple seul ne doit plus être branché');
}
assert.ok(lire('interface/ui-base.js').includes('function cranMolette'), 'interface/ui-base.js : molette discrète présente');
assert.ok(unique.includes('function cranMolette'), 'fichier unique : molette discrète présente');
const pages = lire('interface/pages.js');
assert.ok(pages.includes("CTRL.ext('transpui'") && pages.includes("n === 7 ? 'transpui'"),
  'TRANSPOSER (relatif pour le V-pot SMC) est exposé comme réglage continu pour le petit écran');

console.log('✓ petits écrans : molette, glisser tactile, tap, double tap, cibles discrètes et câblage 8 PISTES');
