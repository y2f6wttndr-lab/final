#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — dossier externe de MÉMOIRE.
 * Charge interface/ui-dossier.js dans un contexte VM avec un faux module natif TambourNatif.
 * Vérifie le choix mémorisé, le nom du projet, la sélection, les chemins et le contenu écrit.
 *
 * Usage : node outils/tester-dossier-memoire.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'interface/ui-dossier.js'), 'utf8');

const ecrits = new Map();
const appels = [];
let choisi = null;
const plugin = {
  async dossierChoisir() { choisi = 'Sauvegardes TAMBOUR'; return { ok: true, nom: choisi }; },
  async dossierEtat() { return choisi ? { ok: true, choisi: true, nom: choisi } : { ok: true, choisi: false }; },
  async dossierOublier() { choisi = null; return { ok: true }; },
  async dossierEcrire(o) {
    if (!choisi) throw new Error('AUCUN DOSSIER CHOISI');
    appels.push(o);
    ecrits.set(o.chemin, o);
    return { ok: true, chemin: o.chemin, octets: o.data.length };
  },
  async dossierLire(o) { return { ok: true, data: ecrits.get(o.chemin) ? ecrits.get(o.chemin).data : '', base64: !!o.base64 }; }
};

const TB = {
  NAMES: ['BATTERIE', 'BASSE', 'CHARLEY', 'CLAP', 'VOIX', 'FM', 'NAPPE', 'ANIMAL'],
  lib: {
    export: async () => JSON.stringify({
      format: 'tambour5-lib', version: 1, items: [
        { kind: 'song', name: 'MON SONG', data: { bpm: 120, marque: 'song' } },
        { kind: 'kit', name: 'KIT/1', data: { marque: 'kit-1' } },
        { kind: 'kit', name: 'KIT:1', data: { marque: 'kit-2' } },
        { kind: 'pattern', name: 'MON PATTERN', data: { marque: 'pattern' } },
        { kind: 'doc', name: 'sons', data: { drum: {} } },
        { kind: 'doc', name: 'roles', data: { marque: 'roles' } },
        { kind: 'doc', name: 'interfaces', data: { marque: 'interfaces' } },
        { kind: 'doc', name: 'controleurs', data: { marque: 'controleurs' } },
        { kind: 'doc', name: 'skins', data: { marque: 'skins' } },
        { kind: 'doc', name: 'inconnu', data: { marque: 'ignore' } }
      ]
    })
  },
  motif: {
    dump: (i) => [{ len: 8 + i, notes: 1 }, { len: 16, notes: 2 }]
  },
  boucles: {
    list: async () => [{ id: 'b1', name: 'REC 1 · A/B' }, { id: 'b2', name: 'REC 1 · A:B' }, { id: 'vide', name: 'VIDE' }],
    get: async (id) => {
      if (id === 'vide') return null;
      return { wav: Uint8Array.from([0, 1, 2, 3, id === 'b1' ? 255 : 127]).buffer };
    }
  }
};
const CTRL = { projectJSON: async () => JSON.stringify({ format: 'tambour5-projet', version: 2, nom: 'MON PROJET', moteur: { marque: 'moteur' } }) };
const MEM = { lib: () => ({ drum: { 'SON 1': { type: 'drum', p: { gain: 0.5 } } } }) };

const ctx = vm.createContext({
  console, btoa, setTimeout, clearTimeout,
  window: null, TB, CTRL, MEM
});
ctx.window = ctx;
ctx.window.TAMBOUR_DOSSIER_ESSAI = plugin;
vm.runInContext(source + '\n;globalThis.__DOSSIER_MEMOIRE = DOSSIER_MEMOIRE;', ctx, { filename: 'interface/ui-dossier.js' });
const DM = ctx.__DOSSIER_MEMOIRE;

(async () => {
  assert.strictEqual(DM.disponible(), true, 'le module natif simulé doit être disponible');
  assert.strictEqual(DM.nomProjet('  mon projet  '), 'MON PROJET');
  const sale = DM.safe('../EVIL:<>');
  assert.ok(!sale.includes('/') && !sale.includes('\\') && !sale.startsWith('.'), 'le nom de dossier doit être assaini');
  assert.strictEqual(DM.safe('   '), '', 'un nom vide doit rester vide');

  const etat0 = await DM.etat();
  assert.strictEqual(etat0.choisi, false, 'aucun dossier au départ');

  const choix = await DM.choisir();
  assert.strictEqual(choix.nom, 'Sauvegardes TAMBOUR');
  const etat1 = await DM.etat();
  assert.strictEqual(etat1.choisi, true);
  assert.strictEqual(etat1.ok, true);
  assert.strictEqual(etat1.nom, 'Sauvegardes TAMBOUR');

  const tout = { projet: true, bibliotheques: true, motifs: true, boucles: true };
  const prep = await DM.preparer('Mon Projet', tout);
  assert.strictEqual(prep.nom, 'MON PROJET');
  const parChemin = new Map(prep.fichiers.map((f) => [f.chemin, f]));
  const attendus = [
    'projet.json',
    'SONGS/MON SONG.json', 'KITS/KIT-1.json', 'KITS/KIT-1 2.json', 'PATTERNS/MON PATTERN.json',
    'ROLES/roles.json', 'ROLES/interfaces.json', 'CONTROLEURS/controleurs.json', 'SKINS/skins.json',
    'SONS/bibliotheque-sons.json', 'BIBLIOTHEQUE/bibliotheque.json',
    'MOTIFS/motifs-t1.json', 'MOTIFS/motifs-t2.json', 'MOTIFS/motifs-t3.json', 'MOTIFS/motifs-t4.json',
    'MOTIFS/motifs-t5.json', 'MOTIFS/motifs-t6.json', 'MOTIFS/motifs-t7.json', 'MOTIFS/motifs-t8.json',
    'BOUCLES/REC 1 · A-B.wav', 'BOUCLES/REC 1 · A-B 2.wav', 'manifeste.json'
  ];
  for (const p of attendus) assert.ok(parChemin.has(p), 'fichier attendu manquant : ' + p);
  assert.ok(!parChemin.has('SONS/sons.json'), 'le document sons doit être écrit une seule fois, dans son format d\'import');
  assert.ok(!parChemin.has('SONS/inconnu.json'), 'un document inconnu ne doit pas être exporté');

  const projet = JSON.parse(parChemin.get('projet.json').data);
  assert.strictEqual(projet.format, 'tambour5-projet');
  assert.strictEqual(projet.moteur.marque, 'moteur');

  const sons = JSON.parse(parChemin.get('SONS/bibliotheque-sons.json').data);
  assert.strictEqual(sons.format, 'tambour5-sons');
  assert.ok(sons.sons.drum['SON 1'], 'la bibliothèque des SONS doit être dans le fichier');

  const kit2 = JSON.parse(parChemin.get('KITS/KIT-1 2.json').data);
  assert.strictEqual(kit2.format, 'tambour5-lib');
  assert.strictEqual(kit2.items.length, 1);
  assert.strictEqual(kit2.items[0].data.marque, 'kit-2');

  const motif8 = JSON.parse(parChemin.get('MOTIFS/motifs-t8.json').data);
  assert.strictEqual(motif8.format, 'tambour5-motifs');
  assert.strictEqual(motif8.piste, 8);
  assert.strictEqual(motif8.slots[0].len, 15);

  const wav = parChemin.get('BOUCLES/REC 1 · A-B.wav');
  assert.strictEqual(wav.base64, true);
  assert.deepStrictEqual([...Buffer.from(wav.data, 'base64')], [0, 1, 2, 3, 255]);
  assert.ok(!parChemin.has('BOUCLES/VIDE.wav'), 'une boucle sans audio ne doit pas être écrite');

  const manifeste = JSON.parse(parChemin.get('manifeste.json').data);
  assert.strictEqual(manifeste.format, 'tambour5-dossier');
  assert.strictEqual(manifeste.nom, 'MON PROJET');
  assert.deepStrictEqual(manifeste.selection, tout);
  assert.ok(manifeste.fichiers.includes('BOUCLES/REC 1 · A-B.wav'));
  assert.ok(!manifeste.fichiers.includes('manifeste.json'));

  for (const f of prep.fichiers) {
    assert.ok(!f.chemin.startsWith('/') && !f.chemin.includes('..'), 'chemin relatif sûr attendu : ' + f.chemin);
  }

  const resultat = await DM.exporter('Mon Projet', tout);
  assert.strictEqual(resultat.ok, true);
  assert.strictEqual(resultat.dossier, 'MON PROJET');
  assert.strictEqual(resultat.n, prep.fichiers.length);
  assert.ok(ecrits.has('MON PROJET/projet.json'), 'le projet doit être écrit sous le dossier du projet');
  assert.ok(ecrits.has('MON PROJET/MOTIFS/motifs-t1.json'));
  assert.ok(ecrits.has('MON PROJET/BOUCLES/REC 1 · A-B.wav'));
  assert.ok(ecrits.has('MON PROJET/manifeste.json'));
  assert.strictEqual(appels[appels.length - 1].chemin, 'MON PROJET/manifeste.json', 'le manifeste est écrit en dernier');
  assert.strictEqual(appels.find((a) => a.chemin.endsWith('.wav')).base64, true);

  const nbAvant = ecrits.size;
  const partiel = await DM.preparer('Autre Projet', { projet: false, bibliotheques: false, motifs: false, boucles: false });
  assert.strictEqual(partiel.fichiers.length, 0, 'sans catégorie, aucun fichier');
  const vide = await DM.exporter('Autre Projet', {});
  assert.strictEqual(vide.ok, false);
  assert.strictEqual(vide.n, 0);
  assert.strictEqual(ecrits.size, nbAvant, 'rien ne doit être écrit sans sélection');

  const seulementProjet = await DM.preparer('Projet Seul', { projet: true, bibliotheques: false, motifs: false, boucles: false });
  assert.strictEqual(seulementProjet.fichiers.map((f) => f.chemin).join(','), 'projet.json,manifeste.json');

  await DM.oublier();
  assert.strictEqual((await DM.etat()).choisi, false, 'OUBLIER doit retirer le dossier mémorisé');

  console.log('✓ dossier externe de MÉMOIRE : choix mémorisé, nom, sélection, bibliothèques, motifs, boucles et manifeste');
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
