#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — tous les contrôles, dans l'ordre, avant tout commit/push.
 *
 * Mêmes contrôles que le job « verifier » de GitHub Actions :
 *   1. les sorties assemblées sont conformes à sources/ ;
 *   2. l'application est complète (références HTML, CSS, JS, images) ;
 *   3. le module MIDI natif installé correspond au correctif du dépôt ;
 *   4. les suites de tests passent ;
 *   5. le style (ESLint) est propre.
 *
 * Usage : node outils/verifier-tout.js   (ou npm run tout-verifier)
 * Prérequis : npm ci (node_modules et ESLint installés).
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const ETAPES = [
  { nom: 'assemblage (sources → sorties)', args: ['outils/assembler.js', '--check'] },
  { nom: 'application complète', args: ['outils/verifier.js'] },
  { nom: 'MIDI natif (correctif installé)', args: ['outils/verifier-midi-natif.js'] },
  { nom: 'tests', args: ['outils/tester.js'] },
  { nom: 'style (ESLint)', args: [path.join('node_modules', 'eslint', 'bin', 'eslint.js'), '.'] }
];

let echecs = 0;
for (const [i, etape] of ETAPES.entries()) {
  const script = path.join(ROOT, etape.args[0]);
  if (!fs.existsSync(script)) {
    console.error(`✗ ${etape.nom} : absent (${etape.args[0]}). Lancer npm ci avant les contrôles.`);
    echecs++;
    continue;
  }
  console.log(`\n── ${i + 1}/${ETAPES.length} · ${etape.nom}`);
  const r = spawnSync(process.execPath, [script, ...etape.args.slice(1)], { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`\n✗ ÉCHEC : ${etape.nom} (code ${r.status == null ? 'inconnu' : r.status})`);
    echecs++;
    break;
  }
}
if (echecs) {
  console.error('\n✗ Contrôles incomplets : corriger avant de committer ou pousser.');
  process.exit(1);
}
console.log(`\n✓ ${ETAPES.length} contrôles réussis : assemblage, application, MIDI natif, tests, style.`);
