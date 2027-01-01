#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — lanceur des tests sans dépendance.
 *
 * Usage : node outils/tester.js
 * Ajouter les nouvelles suites ci-dessous. Chaque suite tourne dans son propre
 * processus ; la première en échec arrête le lanceur.
 */
const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const suites = [
  ['assemblage', ['outils/assembler.js', '--check']],
  ['socle', ['outils/tester-socle.js']],
  ['auto-slice (LOAD · transitoires, zero-crossing, fondu, DC)', ['outils/tester-auto-slice.js']],
  ['session audio iOS (sans coupure WebKit)', ['outils/tester-session-audio.js']],
  ['audio arrière-plan iOS (horloge worklet, veille média)', ['outils/tester-audio-arriere-plan.js']],
  ['navigation des menus (le son ne se coupe plus)', ['outils/tester-navigation-son.js']],
  ['LINK TAMBOUR local (trois iPad, tempo, lecture/arrêt, phase)', ['outils/tester-link-tambour.js']],
  ['Ableton Link (LinkKit) — tempo, lecture/arrêt partagés, phase de rendu', ['outils/tester-link-linkkit.js']],
  ['LINK TAMBOUR — phase AUDIBLE (pas programmés à l’avance, latence, tempo)', ['outils/tester-link-audio.js']],
  ['mapping audio perf↔currentTime (extDiag, beatAudible, recalage)', ['outils/tester-mapping-audio.js']],
  ['LINK TAMBOUR — position audible du moteur (blocs, sortie, getOutputTimestamp)', ['outils/tester-link-horloge.js']],
  ['synchro (OFF · LINK · MIDI) et horloge MIDI indépendante (émission/réception)', ['outils/tester-synchro-esclave.js']],
  ['SYNCHRO MIDI — le choix de la synchro active MIDI automatiquement', ['outils/tester-synchro-midi.js']],
  ['SEQ · DURÉE — incrément pas à pas de 1 à 64', ['outils/tester-seq-duree.js']],
  ['surveillance tactile', ['outils/tester-tactile.js']],
  ['voix et régulateur', ['outils/tester-voix.js']],
  ['correctifs iPad Air 2 (ÉCO, graphe, B7)', ['outils/tester-correctifs-ipad.js']],
  ['mixeur console (EQ · filtre)', ['outils/tester-mixeur.js']],
  ['matrice PAD XY', ['outils/tester-padxy.js']],
  ['miroir SONG du Pi', ['outils/tester-miroir-song.js']],
  ['DVS (position, tampon, session)', ['outils/tester-dvs.js']],
  ['latence DVS (horodatage capture → JS → worklet → bloc)', ['outils/tester-latence-dvs.js']],
  ['disque virtuel (scratch temps réel)', ['outils/tester-disque.js']],
  ['TAMBOUR VINYLE · graphe, disques A/B et crêtes', ['outils/tester-tamvinyle.js']],
  ['calibration DVS (graphe)', ['outils/tester-calibration-dvs.js']],
  ['restauration vinyle (DSP)', ['outils/tester-restauration-vinyle.js']],
  ['mesures mastering (LUFS, true peak 4×)', ['outils/tester-mastering.js']],
  ['midi', ['outils/tester-midi.js']],
  ['pont MIDI iOS (paquets CoreMIDI, START/STOP avec l’horloge)', ['outils/tester-midi-ios.js']],
  ['pont MIDI iOS — horodatage CoreMIDI des F8 (delayMs sans timer JS)', ['outils/tester-midi-horodatage.js']],
  ['pont MIDI iOS — deux SMC-Mixer de même nom', ['outils/tester-midi-ios-doublon.js']],
  ['MIDI natif — réception CoreMIDI (refCon de la connexion)', ['outils/tester-midi-natif-reception.js']],
  ['Mackie étendu (codec SysEx, rejeu des commandes du nouveau pupitre)', ['outils/tester-mackie-ext.js']],
  ['Mackie étendu + SMC-Mixer (Pi et deux SMC reçus ensemble sur le pont natif)', ['outils/tester-mackie-reception.js']],
  ['timecode DJ par MIDI', ['outils/tester-dj-midi.js']],
  ['mapping SMC', ['outils/tester-smc-mapping.js']],
  ['petits écrans (molette + tactile)', ['outils/tester-petits-ecrans.js']],
  ['affichage (courbe de filtre sans arrêt de la boucle)', ['outils/tester-affichage.js']],
  ['mémoire', ['outils/tester-memoire.js']],
  ['mémoire · dossier externe (choix mémorisé, tout sauvegarder)', ['outils/tester-dossier-memoire.js']],
  ['rôles et bundle (FULL BUNDLE seul livré)', ['outils/tester-roles.js']],
  ['aléatoire', ['outils/tester-aleatoire.js']],
  ['modes intelligents', ['outils/tester-smart.js']],
  ['audit aléatoire', ['outils/audit-coherence.js', '--tirages=10000', '--graine=1']],
  ['audit répétition', ['outils/audit-repetition.js', '--tirages=500', '--graine=1']],
  ['inventaire générateurs', ['outils/inventaire-generateurs.js']],
  ['audit effets', ['scripts/audit-pfx.js', '--calme']],
  ['audit routage', ['outils/audit-routage.js']]
];

let echecs = 0;
for (const [nom, args] of suites) {
  console.log(`── tests · ${nom}`);
  const [script, ...parametres] = args;
  const r = spawnSync(process.execPath, [path.join(ROOT, script), ...parametres], {
    cwd: ROOT,
    stdio: 'inherit'
  });
  if (r.error) {
    console.error(`✗ ${nom} : ${r.error.message}`);
    echecs++;
    break;
  }
  if (r.status !== 0) {
    console.error(`✗ ${nom} : code ${r.status}`);
    echecs++;
    break;
  }
}

if (echecs) process.exit(1);
console.log(`✓ ${suites.length} suites de tests réussies`);
