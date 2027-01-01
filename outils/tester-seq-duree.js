#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — SEQ · DURÉE : incrément pas à pas de 1 à 64 pas.
 *
 * Le potentiomètre DURÉE du mode SEQ (matrice) avançait par paliers
 * 0,25 · 0,5 · 1 · 2 · 4 · 8 · 16 · 32 · 64. Il doit maintenant faire
 * +1 / -1 à chaque cran, borné à 1..64, avec une position linéaire sur la course.
 *
 * Usage : node outils/tester-seq-duree.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'interface', 'modes.js'), 'utf8');
const debut = src.indexOf("l: () => 'DURÉE'");
assert.ok(debut > 0, 'le potentiomètre DURÉE du mode SEQ est introuvable');
const bloc = src.slice(debut, src.indexOf("l: () => 'ACCENT'", debut));
assert.ok(bloc.length > 0, 'bloc DURÉE incomplet');
assert.ok(bloc.includes('clamp(Math.round(st.gt || 1) + s, 1, 64)'),
  'DURÉE : un cran d’encodeur doit faire +1/-1, borné de 1 à 64');
assert.ok(bloc.includes(') / 63'), 'DURÉE : la course 1..64 doit être linéaire (63 intervalles)');
assert.ok(bloc.includes('Math.max(1, Math.min(64, Math.round(st.gt || 1)))'),
  'DURÉE : la valeur affichée est l’entier 1..64');
assert.ok(!/GTS\s*=/.test(src), 'les anciens paliers GTS du séquenceur ne doivent plus servir à DURÉE');
console.log('✓ SEQ · DURÉE : incrément pas à pas de 1 à 64 (un cran = un pas)');
