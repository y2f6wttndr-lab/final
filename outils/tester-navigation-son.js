#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — la navigation dans les menus ne coupe pas le son.
 *
 * Contrôles de non-régression : ouvrir MÉMOIRE ou un autre menu, changer de page CLAVIER ⇄ MIXEUR,
 * ou passer sur une autre appli ne doit ni faire TB.allOff(), ni arrêter les touches du clavier.
 * Les notes se relâchent au doigt/clavier/MIDI ; les touches physiques restées tenues sont libérées au retour.
 *
 * Usage : node outils/tester-navigation-son.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const base = lire('interface/ui-base.js');
const clavier = lire('interface/ui-clavier.js');
const pages = lire('interface/pages.js');
const memoire = lire('interface/ui-memoire.js');
const tranches = lire('sources/ui/ui-pistes/03-sons-tranches.js');
const matrice = lire('sources/ui/ui-pistes/02-matrice.js');
const effets = lire('interface/ui-effets.js');
const faceplate = lire('interface/ui-faceplate.js');
const entrees = lire('interface/entrees.js');

// 1. Ouvrir une bulle/menu (dont MÉMOIRE) ne fait plus de TB.allOff par défaut.
const pop = base.slice(base.indexOf('function pop(anchor, build'), base.indexOf('function pop(anchor, build') + 900);
assert.ok(pop && !pop.includes('TB.allOff) TB.allOff()'), 'pop() ne doit pas couper le son à l’ouverture d’un menu');
assert.ok(!base.includes('if (!o.sansSilence)'), 'l’ancien silence automatique des bulles doit avoir disparu');

// 2. Changer d'écran / de page ne relâche plus le clavier.
assert.ok(!base.includes('U.screens.clavier.stopAll'), 'UI.show() ne doit plus arrêter les notes du clavier');
assert.ok(pages.includes('exit() { stopClavKeys(); }'), 'quitter CLAVIER ne doit libérer que les touches tenues du SMC');
assert.ok(!pages.includes('U.screens.clavier.stopAll'), 'la sortie de la page CLAVIER ne doit pas couper les notes');
assert.ok(tranches.includes('if (edit._pg !== pg) edit._pg = pg;'), 'le changement de page ne doit plus arrêter les touches');
assert.ok(!tranches.includes('UI.screens.clavier.stopAll'), 'l’écran 8 PISTES ne doit plus arrêter le clavier au changement de page');
assert.ok(tranches.includes('renderSons(i, false);'), 'ouvrir le choix des sons ne doit pas couper les notes');

// 3. Ni blur (menu, clavier iOS) ni changement d'appli ne coupe les notes.
assert.ok(!base.split(/\r?\n/).some((l) => l.includes("addEventListener('blur'") && l.includes('TB.allOff')),
  'le blur ne doit pas relâcher toutes les notes');
assert.ok(!base.split(/\r?\n/).some((l) => l.includes("addEventListener('visibilitychange'") && l.includes('TB.allOff')),
  'passer sur une autre appli ne doit pas relâcher toutes les notes');
assert.ok(!clavier.includes("window.addEventListener('blur'"), 'le clavier ne doit plus relâcher ses touches sur un blur interne');
assert.ok(clavier.includes("document.addEventListener('visibilitychange'") && clavier.includes('if (!enArriere) return;'),
  'le clavier ne libère les touches physiques restées tenues qu’au retour dans l’app');
assert.ok(memoire.includes('ne pas ouvrir le clavier iOS') && !memoire.includes('inp.focus('), 'MÉMOIRE ne doit pas ouvrir le clavier iOS à l’arrivée');
assert.ok(!entrees.includes("window.addEventListener('blur'") && entrees.includes('if (!enArriere) return;'), 'les touches d’entrée ne doivent pas être relâchées pendant le changement d’appli');
assert.ok(!effets.includes("window.addEventListener('blur', dropAll)"), 'les effets tenus ne doivent pas être relâchés sur un blur interne');
assert.ok(!faceplate.includes("window.addEventListener('blur', abandonMat)"), 'la matrice de façade ne doit pas être abandonnée sur un blur interne');
assert.ok(!matrice.includes("window.addEventListener('blur', abandon)"), 'la matrice ne doit pas être abandonnée sur un blur interne');
assert.ok(effets.includes('if (!enArriere) return;') && faceplate.includes('if (!enArriere) return;') && matrice.includes('if (!enArriere) return;'),
  'les gestes tenus ne sont abandonnés qu’au retour dans l’app');

console.log('✓ navigation : menus, CLAVIER ⇄ MIXEUR et changement d’appli ne coupent plus le son');
