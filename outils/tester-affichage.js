#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — la boucle d'affichage ne doit pas s'arrêter sur une piste non-batterie.
 *
 * Régression iPad : la piste T8 NAPPES, sélectionnée avec une page FILTRE sans enveloppe ADSR,
 * provoquait « ReferenceError: Can't find variable: p » à chaque image dans ui-pistes.js.
 * L'exception interrompait E.frame(now) avant le tracé des graphes : l'interface restait noire.
 *
 * On exécute ici la vraie fonction curveView() de l'interface assemblée avec un état minimal.
 * Usage : node outils/tester-affichage.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const assemble = lire('interface/ui-pistes.js');

const debut = assemble.indexOf('function curveView() {');
const fin = assemble.indexOf('\n    function sigOf', debut);
assert.ok(debut >= 0 && fin > debut, 'curveView() introuvable dans interface/ui-pistes.js');
const source = assemble.slice(debut, fin) + '\ncurveView;';

const piste = { type: 'tts', algo: 0, mode: 0, filt: 0, p: { cut: 2400, res: 0.25, ftype: 1 } };
const contexte = vm.createContext({
  ST: { fxMode: 0, page: 0, sel: 7 },
  ETAT: { kit: { v: [null, null, null, null, null, null, null, piste] } },
  TB: { modules: {}, mastering: { presets: [] } },
  PARAMS: { pages: () => [{ k: ['cut', 'res', 'ftype'], n: 'FILTRE' }], FXPAGES: [] }
});
const curveView = vm.runInContext(source, contexte, { filename: 'interface/ui-pistes.js#curveView' });
const V = curveView();
assert.strictEqual(V.v, 'dfilt', 'une piste synthé sur une page FILTRE doit afficher la courbe de filtre');
assert.strictEqual(V.t, 'FILTRE');
assert.strictEqual(V.fc, 2400, 'la fréquence de coupure provient du réglage p.cut');
assert.strictEqual(V.res, 0.25);
assert.strictEqual(V.ft, 1);

console.log('✓ affichage : curveView() sur une piste non-batterie avec filtre ne lève plus ReferenceError');
