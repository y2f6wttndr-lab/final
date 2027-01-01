/* TAMBOUR·5 — interface : DOSSIER TAMBOUR (v2 point 8, v3 « fichiers »). Dans l'app iPad : Documents › TAMBOUR, visible dans
 * l'app Fichiers et dans Finder / iTunes (partage de fichiers). Module officiel @capacitor/filesystem.
 *   TAMBOUR/SONGS  KITS  PATTERNS   un fichier .json par élément de la bibliothèque
 *           SONS  ROLES  CONTROLEURS  SKINS   les bibliothèques de l'interface (un fichier chacune)
 *           BOUCLES                   les boucles enregistrées, en .wav
 *           PROJETS                   le projet en cours (et ceux qu'on y dépose)
 * RANGER écrit tout ; REPRENDRE lit ce qu'on y a déposé (fichiers .json de TAMBOUR) et l'ajoute à la bibliothèque.
 * Sur PC, le module n'existe pas : MÉMOIRE › SONGS › EXPORTER / IMPORTER fait le même travail en un fichier.
 * Licence : GPL-3.0 (voir CREDITS.md).
 */
const DOSSIER = (() => {
  'use strict';
  const FS = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem) || window.TAMBOUR_FS_ESSAI || null;
  const D = 'DOCUMENTS', ROOT = 'TAMBOUR';
  const DIR = { song: 'SONGS', kit: 'KITS', pattern: 'PATTERNS' }, DOC = { sons: 'SONS', roles: 'ROLES', interfaces: 'ROLES', controleurs: 'CONTROLEURS', skins: 'SKINS' };
  const safe = (n) => String(n).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60);
  const put = (path, data, bin) => FS().writeFile(Object.assign({ path: ROOT + '/' + path, data, directory: D, recursive: true }, bin ? {} : { encoding: 'utf8' }));
  function b64(ab) { const u = new Uint8Array(ab); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
  async function exportAll() {
    if (!FS()) return 0; let n = 0;
    const lib = JSON.parse(await TB.lib.export());
    for (const it of lib.items) {
      if (it.kind === 'doc') { const d = DOC[it.name]; if (!d) continue; await put(d + '/' + safe(it.name) + '.json', JSON.stringify({ format: 'tambour5-lib', version: 1, items: [it] })); n++; continue; }
      const d = DIR[it.kind]; if (!d) continue; await put(d + '/' + safe(it.name) + '.json', JSON.stringify({ format: 'tambour5-lib', version: 1, items: [it] })); n++;
    }
    try { for (const b of await TB.boucles.list()) { const r = await TB.boucles.get(b.id); const wav = r && (r.wav || r.data); if (wav) { await put('BOUCLES/' + safe(b.name) + '.wav', b64(wav instanceof Blob ? await wav.arrayBuffer() : wav), true); n++; } } } catch (e) { /* pas de boucles */ }
    await put('PROJETS/projet-en-cours.json', await CTRL.projectJSON()); n++;
    return n;
  }
  async function importAll() {
    if (!FS()) return 0; let n = 0;
    for (const d of ['SONGS', 'KITS', 'PATTERNS', 'SONS', 'ROLES', 'CONTROLEURS', 'SKINS', 'PROJETS']) {
      let L = []; try { L = (await FS().readdir({ path: ROOT + '/' + d, directory: D })).files || []; } catch (e) { continue; }
      for (const f of L) {
        const name = typeof f === 'string' ? f : f.name; if (!/\.json$/i.test(name)) continue;
        try {
          const j = JSON.parse((await FS().readFile({ path: ROOT + '/' + d + '/' + name, directory: D, encoding: 'utf8' })).data);
          if (j.format === 'tambour5-lib') { const r = await TB.lib.import(j); n += r.n || 0; }
          else if (j.format === 'tambour5-projet' || j.format === 'tambour5') { const r = await TB.lib.import({ format: 'tambour5-lib', items: [{ kind: 'song', name: safe(name.replace(/\.json$/i, '')).toUpperCase(), data: j.moteur || j }] }); n += r.n || 0; }
        } catch (e) { console.warn('fichier illisible', name, e); }
      }
    }
    if (typeof MEM !== 'undefined' && MEM.boot) await MEM.boot();
    return n;
  }
  return { exportAll, importAll, get available() { return !!FS(); } };
})();

/* DOSSIER_MEMOIRE — dossier choisi par l'utilisateur, HORS du dossier TAMBOUR de l'app (iCloud Drive, Sur mon iPad…).
 * Le choix est un signet de sécurité rangé dans le trousseau par le module natif TambourNatif : il est retrouvé
 * au prochain lancement et, dans la mesure où iPadOS le conserve, après une réinstallation.
 * L'export crée un sous-dossier au nom du projet et n'écrit que la sélection demandée :
 *   PROJET          projet.json
 *   BIBLIOTHÈQUES   SONGS/ KITS/ PATTERNS/ SONS/ ROLES/ CONTROLEURS/ SKINS/   (un .json par élément)
 *   BOUCLES         BOUCLES/*.wav
 *   manifeste.json  la liste de ce qui a été écrit, le nom du projet et la date.
 * Aucun fichier du dossier choisi n'est supprimé : les fichiers de même chemin sont remplacés, les autres restent.
 */
const DOSSIER_MEMOIRE = (() => {
  'use strict';
  const NATIF = () => {
    const P = window.Capacitor && window.Capacitor.Plugins;
    return (P && P.TambourNatif) || window.TAMBOUR_DOSSIER_ESSAI || null;
  };
  const DIR = { song: 'SONGS', kit: 'KITS', pattern: 'PATTERNS' };
  const DOC = { sons: 'SONS', roles: 'ROLES', interfaces: 'ROLES', controleurs: 'CONTROLEURS', skins: 'SKINS' };
  const safe = (n) => String(n == null ? '' : n).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 60).replace(/[.\s]+$/g, '');
  const nomProjet = (n) => safe(String(n == null ? '' : n).trim().toUpperCase()) || 'PROJET';
  function b64(buf) {
    const u = new Uint8Array(buf); let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  async function base64Wav(wav) {
    if (!wav) return null;
    let ab = null;
    if (Object.prototype.toString.call(wav) === '[object ArrayBuffer]') ab = wav;
    else if (ArrayBuffer.isView(wav)) ab = wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength);
    else if (typeof Blob !== 'undefined' && wav instanceof Blob) ab = await wav.arrayBuffer();
    else if (wav.buffer && Object.prototype.toString.call(wav.buffer) === '[object ArrayBuffer]') ab = wav.buffer;
    return ab ? b64(ab) : null;
  }
  function cheminUnique(utilises, dossier, base, ext) {
    let nom = base, i = 1;
    const cle = (n) => (dossier + '/' + n + ext).toLowerCase();
    while (utilises.has(cle(nom))) { i++; nom = base + ' ' + i; }
    utilises.add(cle(nom));
    return dossier + '/' + nom + ext;
  }
  const disponible = () => {
    const P = NATIF();
    return !!(P && typeof P.dossierChoisir === 'function' && typeof P.dossierEtat === 'function' && typeof P.dossierEcrire === 'function');
  };
  async function etat() {
    const P = NATIF(); if (!P || typeof P.dossierEtat !== 'function') return { ok: false, choisi: false, motif: 'DOSSIER MÉMOIRE INDISPONIBLE' };
    return P.dossierEtat();
  }
  async function choisir() {
    const P = NATIF(); if (!P || typeof P.dossierChoisir !== 'function') throw new Error('DOSSIER MÉMOIRE INDISPONIBLE DANS CETTE VERSION');
    return P.dossierChoisir();
  }
  async function oublier() {
    const P = NATIF(); if (!P || typeof P.dossierOublier !== 'function') throw new Error('DOSSIER MÉMOIRE INDISPONIBLE DANS CETTE VERSION');
    return P.dossierOublier();
  }
  async function ecrire(chemin, data, base64) {
    const P = NATIF(); if (!P || typeof P.dossierEcrire !== 'function') throw new Error('DOSSIER MÉMOIRE INDISPONIBLE DANS CETTE VERSION');
    return P.dossierEcrire({ chemin, data: String(data), base64: !!base64 });
  }
  async function lire(chemin, base64) {
    const P = NATIF(); if (!P || typeof P.dossierLire !== 'function') throw new Error('DOSSIER MÉMOIRE INDISPONIBLE DANS CETTE VERSION');
    return P.dossierLire({ chemin, base64: !!base64 });
  }
  // Prépare la liste des fichiers sans rien écrire : utilisé par l'export et par les tests.
  async function preparer(nom, selection) {
    const N = nomProjet(nom), sel = selection || {};
    const fichiers = [], utilises = new Set();
    if (sel.projet) fichiers.push({ chemin: 'projet.json', data: await CTRL.projectJSON(), base64: false });
    let lib = null;
    if (sel.bibliotheques) {
      lib = { items: [] };
      try { lib = JSON.parse(await TB.lib.export()); } catch (e) { throw new Error('BIBLIOTHÈQUE ILLISIBLE : ' + (e && e.message ? e.message : e)); }
      for (const it of (lib.items || [])) {
        if (!it || !it.name || typeof it !== 'object') continue;
        if (it.kind === 'doc' && it.name === 'sons') continue;   // la bibliothèque des SONS est écrite ci-dessous, dans son format d'import
        const d = it.kind === 'doc' ? DOC[it.name] : DIR[it.kind];
        if (!d) continue;
        const base = safe(it.name) || 'SANS-NOM';
        const chemin = cheminUnique(utilises, d, base, '.json');
        fichiers.push({ chemin, data: JSON.stringify({ format: 'tambour5-lib', version: 1, items: [it] }), base64: false });
      }
      // La bibliothèque des SONS est un document à part (ui-memoire.js) : fichier lisible par MÉMOIRE › SONS › IMPORTER.
      if (typeof MEM !== 'undefined' && MEM.lib) {
        try {
          fichiers.push({
            chemin: cheminUnique(utilises, 'SONS', 'bibliotheque-sons', '.json'),
            data: JSON.stringify({ format: 'tambour5-sons', version: 1, date: Date.now(), sons: MEM.lib() }), base64: false
          });
        } catch (e) { /* bibliothèque des sons indisponible : le reste est exporté */ }
      }
      fichiers.push({ chemin: cheminUnique(utilises, 'BIBLIOTHEQUE', 'bibliotheque', '.json'), data: JSON.stringify(lib), base64: false });
    }
    if (sel.motifs) {
      for (let i = 0; i < 8; i++) {
        try {
          fichiers.push({
            chemin: cheminUnique(utilises, 'MOTIFS', 'motifs-t' + (i + 1), '.json'),
            data: JSON.stringify({ format: 'tambour5-motifs', version: 1, piste: i + 1, nom: TB.NAMES[i], date: Date.now(), slots: TB.motif.dump(i) }),
            base64: false
          });
        } catch (e) { /* une piste sans motif n'empêche pas les autres */ }
      }
    }
    if (sel.boucles) {
      let L = [];
      try { L = await TB.boucles.list(); } catch (e) { L = []; }
      for (const b of L) {
        try {
          const r = await TB.boucles.get(b.id);
          const wav = r && (r.wav || r.data);
          const data = await base64Wav(wav);
          if (!data) continue;
          const base = safe(b.name) || 'BOUCLE';
          fichiers.push({ chemin: cheminUnique(utilises, 'BOUCLES', base, '.wav'), data, base64: true });
        } catch (e) { /* une boucle illisible n'empêche pas les autres */ }
      }
    }
    if (fichiers.length) {
      fichiers.push({
        chemin: 'manifeste.json',
        data: JSON.stringify({
          format: 'tambour5-dossier', version: 1, application: 'TAMBOUR BATTERIE', nom: N, date: new Date().toISOString(),
          selection: { projet: !!sel.projet, bibliotheques: !!sel.bibliotheques, motifs: !!sel.motifs, boucles: !!sel.boucles },
          fichiers: fichiers.map((f) => f.chemin)
        }, null, 1),
        base64: false
      });
    }
    return { nom: N, fichiers };
  }
  async function exporter(nom, selection) {
    if (!disponible()) throw new Error('DANS L’APP IPAD, CHOISISSEZ D’ABORD UN DOSSIER (ICLOUD DRIVE OU SUR MON IPAD)');
    const { nom: N, fichiers } = await preparer(nom, selection);
    if (!fichiers.length) return { ok: false, motif: 'RIEN À EXPORTER', n: 0, dossier: N };
    for (const f of fichiers) await ecrire(N + '/' + f.chemin, f.data, f.base64);
    return { ok: true, dossier: N, n: fichiers.length, fichiers: fichiers.map((f) => f.chemin) };
  }
  return { disponible, etat, choisir, oublier, ecrire, lire, preparer, exporter, safe, nomProjet };
})();
