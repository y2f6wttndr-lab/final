#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — vérifie le module MIDI natif réellement installé.
 *
 * La version 8.0.1 du paquet npm perd des paquets CoreMIDI. Le projet utilise
 * donc une copie corrigée dans plugins/capacitor-midi-device. Ce contrôle
 * échoue si npm a installé autre chose, ou si le correctif a disparu.
 *
 * Usage : node outils/verifier-midi-natif.js [--court]
 *   --court  n'affiche que la version et le marqueur, pour out/version.txt
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const REL_LOCAL = 'plugins/capacitor-midi-device';
const REL_INSTALLE = 'node_modules/@eugabrielsilva/capacitor-midi-device';
const LOCAL = path.join(ROOT, REL_LOCAL);
const INSTALLE = path.join(ROOT, REL_INSTALLE);
const PAQUET = '@eugabrielsilva/capacitor-midi-device';
const VERSION_ATTENDUE = '8.0.1';
const CORRECTIF = 'paquets-midi-2';

function echec(message) {
  console.error(`✗ MIDI natif : ${message}`);
  process.exit(1);
}

function lireJson(fichier, quoi) {
  try {
    return JSON.parse(fs.readFileSync(fichier, 'utf8'));
  } catch {
    echec(`${quoi} illisible ou absent : ${fichier}`);
  }
}

function reel(fichier) {
  try {
    const chemin = fs.realpathSync.native(fichier);
    return process.platform === 'win32' ? chemin.toLowerCase() : chemin;
  } catch {
    echec(`absent : ${fichier} (lancer npm ci avant cette vérification)`);
  }
}

if (reel(LOCAL) !== reel(INSTALLE)) {
  echec(`${REL_INSTALLE} n'est pas la copie locale corrigée de ${REL_LOCAL}`);
}

const paquetLocal = lireJson(path.join(LOCAL, 'package.json'), 'package.json local');
const paquetInstalle = lireJson(path.join(INSTALLE, 'package.json'), 'package.json installé');
if (paquetLocal.name !== PAQUET || paquetInstalle.name !== PAQUET) {
  echec(`nom de paquet inattendu (attendu : ${PAQUET})`);
}
if (paquetLocal.version !== VERSION_ATTENDUE || paquetInstalle.version !== VERSION_ATTENDUE) {
  echec(`version inattendue (attendu : ${VERSION_ATTENDUE}, lu : ${paquetLocal.version} / ${paquetInstalle.version})`);
}
if (paquetLocal.tambourCorrectif !== CORRECTIF || paquetInstalle.tambourCorrectif !== CORRECTIF) {
  echec(`marqueur du correctif absent (attendu : ${CORRECTIF})`);
}

const racine = lireJson(path.join(ROOT, 'package.json'), 'package.json du projet');
const dependance = racine.dependencies && racine.dependencies[PAQUET];
if (dependance !== `file:${REL_LOCAL}`) {
  echec(`package.json doit dépendre de "file:${REL_LOCAL}" (lu : ${dependance})`);
}

const sourcePlugin = path.join(INSTALLE, 'ios/Plugin/CapacitorMIDIDevicePlugin.swift');
const sourceLecteur = path.join(INSTALLE, 'ios/Plugin/MIDIPacketListReader.swift');
let plugin;
let lecteur;
try {
  plugin = fs.readFileSync(sourcePlugin, 'utf8');
  lecteur = fs.readFileSync(sourceLecteur, 'utf8');
} catch {
  echec('les sources Swift du correctif sont absentes du module installé');
}

// La synchro MIDI dépend de l'horodatage d'origine de chaque paquet : le pont
// doit lire la liste avec le lecteur corrigé qui conserve ces horodatages.
if (!plugin.includes('MIDIPacketListReader.readTimed(packetListPointer)')) {
  echec('le plugin installé n’utilise pas le lecteur CoreMIDI horodaté corrigé');
}
if (/var packet = packetList\.packet|MIDIPacketNext\(&packet\)/.test(plugin)) {
  echec('le plugin installé contient encore le parcours CoreMIDI défectueux');
}
if (!lecteur.includes('MIDIPacketNext(packet)') || !lecteur.includes('UnsafeBufferPointer(start: data, count: length)')) {
  echec('le lecteur CoreMIDI installé ne correspond pas au correctif attendu');
}
if (!plugin.includes('endpointIdsByKind') || !plugin.includes('while used.contains(candidate)')
  || !plugin.includes('candidate = "\\(baseId)#\\(rank)"')) {
  echec('les identifiants MIDI ne distinguent plus deux appareils au même uniqueID ni ne restent stables par endpoint');
}

const version = `${VERSION_ATTENDUE}+tambour.2 ${CORRECTIF}`;
if (process.argv.includes('--court')) {
  console.log(version);
} else {
  console.log(`✓ MIDI natif : ${PAQUET}@${VERSION_ATTENDUE}+tambour.2 · ${CORRECTIF}`);
  console.log(`  installé depuis : ${path.relative(ROOT, reel(INSTALLE))}`);
}
