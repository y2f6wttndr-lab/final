#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — réception CoreMIDI du module natif (sens boîtier → TAMBOUR).
 *
 * MIDIReadProc reçoit DEUX pointeurs : readProcRefCon (valeur donnée à
 * MIDIInputPortCreate) et srcConnRefCon (valeur donnée à MIDIPortConnectSource
 * pour la source qui parle). Le plugin crée son port avec readProcRefCon = nil
 * et range le contexte de chaque source dans srcConnRefCon. S'il lit le premier
 * pointeur au lieu du second, chaque paquet entrant est abandonné : les voyants
 * et les pages partent bien vers le SMC, mais aucune commande du SMC n'arrive.
 *
 * Le plugin Swift ne se compile pas sur les postes sans Xcode : ce test contrôle
 * la source du fork versionnée dans plugins/ (la CI n'installe pas node_modules
 * avant de lancer les tests : la copie npm, simple lien local ici, n'y existe pas).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN = path.join(ROOT, 'plugins/capacitor-midi-device/ios/Plugin/CapacitorMIDIDevicePlugin.swift');
const swift = fs.readFileSync(PLUGIN, 'utf8');

// 1. Le port d'entrée est créé sans contexte de port : le seul pointeur valable est celui de la connexion.
const portCreate = swift.match(/MIDIInputPortCreate\(([\s\S]*?)\)\s*\n\s*return status == noErr/);
assert(portCreate, 'MIDIInputPortCreate introuvable dans le plugin natif');
assert(/readProc\s*,\s*nil\s*,\s*&inputPort/.test(portCreate[1].replace(/\s+/g, ' ')),
  'le port d’entrée doit être créé avec readProcRefCon = nil (le contexte est porté par la connexion)');

// 2. MIDIPortConnectSource reçoit le contexte de la source (sourceConnRefCon).
assert(/MIDIPortConnectSource\(inputPort,\s*endpoint,\s*Unmanaged\.passUnretained\(context\)\.toOpaque\(\)\)/.test(swift),
  'MIDIPortConnectSource doit recevoir le contexte de la source en refCon');

// 3. Le callback lit le TROISIÈME paramètre (srcConnRefCon), pas le deuxième (readProcRefCon).
const proc = swift.match(/let readProc:\s*MIDIReadProc\s*=\s*\{([\s\S]*?)\}\s*\n\s*let status = MIDIInputPortCreate/);
assert(proc, 'MIDIReadProc introuvable dans le plugin natif');
const body = proc[1];
const params = body.match(/^\s*([^=\n]+?)\s+in\s*\n/);
assert(params, 'les paramètres de MIDIReadProc sont illisibles');
const noms = params[1].split(',').map((s) => s.trim());
assert.strictEqual(noms.length, 3, 'MIDIReadProc prend packetList, readProcRefCon et srcConnRefCon');
assert.strictEqual(noms[1], '_', 'le readProcRefCon du port (nil) ne doit pas être lu comme un contexte');
const src = noms[2];
assert(src && src !== '_', 'le troisième paramètre (srcConnRefCon) doit être nommé et utilisé');
assert(new RegExp('Unmanaged<MIDISourceContext>\\.fromOpaque\\(' + src + '\\)').test(body),
  'le contexte de la source doit être lu dans srcConnRefCon : sans cela, aucun message entrant n’est traité');
assert(new RegExp('handleMidiPacketList\\(packetList, sourceId:\\s*context\\.sourceId\\)').test(body),
  'le paquet entrant doit être remis au plugin avec l’identifiant de sa source');

// 4. Le testeur historique de réception du Pi/des SMC dépend de ce même chemin.
console.log('✓ MIDI natif : les paquets entrants sont lus avec le refCon de la connexion (SMC in rétabli)');
