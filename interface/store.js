/* TAMBOUR·5 — accès centralisé aux petits réglages du navigateur.
 * Les noms physiques des clés existantes sont conservés. Les grosses données
 * (projet, bibliothèques, échantillons) restent dans leurs magasins IndexedDB.
 * Une erreur de stockage n'est jamais masquée : elle est journalisée et rendue
 * à l'appelant sous forme de booléen ou de valeur par défaut.
 */
const STORE = (() => {
  'use strict';
  const registre = new Map();

  // [RÉGLAGES] Sauvegarde manuelle de tous les réglages de l'appli. Un clic dans RÉGLAGES › SAUVEGARDE
  // écrit cet instantané sous une seule clé ; il est réappliqué AVANT la lecture des réglages au
  // démarrage suivant. Une fois créé, il suit automatiquement chaque changement de réglage.
  // Le projet, les sons, les journaux et les marqueurs de migration restent hors de l'instantané.
  const SNAP = 'tambour5.reglages.snapshot';
  const HORS_REGLAGES = new Set([
    'tambour5.v1', 'tambour5.sons.v1', 'tambour5.dev.journal', 'tambour5.tampon.vu', 'tambour5.audio.test',
    'tambour5.niveau.mesure', 'tambour5.rotation.v1', 'tambour5.p4mode.repare', 'tambour5.p4propose',
    'tambour5.audio.profil'
  ]);
  let instantane = null, instantaneActif = false;

  function estReglage(cle) {
    return typeof cle === 'string' && cle.startsWith('tambour5.') && cle !== SNAP && !HORS_REGLAGES.has(cle);
  }
  function ecrireInstantane() {
    if (!instantaneActif || !instantane) return false;
    try { localStorage.setItem(SNAP, JSON.stringify(instantane)); return true; }
    catch (e) {
      // Stockage plein : une sauvegarde figée pourrait écraser des réglages plus récents au démarrage
      // suivant. On la retire plutôt que de restaurer un état dépassé ; l'échec est journalisé.
      instantane = null; instantaneActif = false;
      try { localStorage.removeItem(SNAP); } catch (e2) { /* rien */ }
      signaler(e);
      return false;
    }
  }
  function suivreReglage(cle, valeur) {
    if (!instantaneActif || !instantane || !estReglage(cle)) return;
    if (valeur == null) delete instantane.valeurs[cle]; else instantane.valeurs[cle] = valeur;
    instantane.date = Date.now();
    ecrireInstantane();
  }

  function signaler(e) {
    if (typeof journal !== 'undefined' && journal.avertir) journal.avertir('store', e);
  }
  function disponible() {
    try { return typeof localStorage !== 'undefined' && !!localStorage; } catch (e) { return false; }
  }
  function cleValide(cle) {
    return typeof cle === 'string' && cle.length > 0;
  }

  function lireTexte(cle, defaut = null) {
    if (!cleValide(cle)) return defaut;
    if (!disponible()) return defaut;
    try {
      const v = localStorage.getItem(cle);
      return v == null ? defaut : v;
    } catch (e) {
      signaler(e);
      return defaut;
    }
  }
  function ecrireTexte(cle, valeur) {
    if (!cleValide(cle) || !disponible()) return false;
    try {
      const texte = String(valeur);
      localStorage.setItem(cle, texte);
      suivreReglage(cle, texte);
      return true;
    } catch (e) {
      signaler(e);
      return false;
    }
  }
  function retirer(cle) {
    if (!cleValide(cle) || !disponible()) return false;
    try {
      localStorage.removeItem(cle);
      suivreReglage(cle, null);
      return true;
    } catch (e) {
      signaler(e);
      return false;
    }
  }
  function lireJson(cle, defaut = null) {
    const brut = lireTexte(cle, null);
    if (brut == null) return defaut;
    try { return JSON.parse(brut); }
    catch (e) {
      signaler(e);
      return defaut;
    }
  }
  function ecrireJson(cle, valeur) {
    let texte;
    try { texte = JSON.stringify(valeur); }
    catch (e) {
      signaler(e);
      return false;
    }
    if (texte === undefined) {
      signaler(new Error('valeur non sérialisable pour ' + cle));
      return false;
    }
    return ecrireTexte(cle, texte);
  }

  // [RÉGLAGES] reconstruit l'instantané à partir de ce qui est réellement enregistré maintenant.
  function reglagesSauver() {
    if (!disponible()) return { ok: false, n: 0, octets: 0, erreur: 'STOCKAGE INDISPONIBLE' };
    const valeurs = {};
    let n = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const cle = localStorage.key(i);
        if (!estReglage(cle)) continue;
        const v = localStorage.getItem(cle);
        if (v == null) continue;
        valeurs[cle] = v; n++;
      }
    } catch (e) { signaler(e); return { ok: false, n: 0, octets: 0, erreur: 'LECTURE IMPOSSIBLE' }; }
    const nouveau = { genere: 'tambour5-reglages', version: 1, date: Date.now(), valeurs };
    let texte;
    try { texte = JSON.stringify(nouveau); }
    catch (e) { signaler(e); return { ok: false, n, octets: 0, erreur: 'SÉRIALISATION IMPOSSIBLE' }; }
    try { localStorage.setItem(SNAP, texte); }
    catch (e) { signaler(e); return { ok: false, n, octets: 0, erreur: 'MÉMOIRE PLEINE' }; }
    instantane = nouveau; instantaneActif = true;
    return { ok: true, n, octets: texte.length, date: nouveau.date };
  }
  // [RÉGLAGES] applique un instantané (texte JSON ou objet) : utilisé au chargement et par les essais.
  function reglagesRestaurer(texte) {
    let o = texte;
    try { if (typeof texte === 'string') o = JSON.parse(texte); }
    catch (e) { signaler(e); return false; }
    if (!o || o.genere !== 'tambour5-reglages' || o.version !== 1 || !o.valeurs || typeof o.valeurs !== 'object') return false;
    try {
      for (const cle of Object.keys(o.valeurs)) {
        const v = o.valeurs[cle];
        if (!estReglage(cle) || typeof v !== 'string') continue;
        localStorage.setItem(cle, v);
      }
    } catch (e) { signaler(e); return false; }
    instantane = o; instantaneActif = true;
    return true;
  }
  function reglagesEtat() {
    if (!instantaneActif || !instantane) return { actif: false, date: 0, n: 0 };
    return { actif: true, date: +instantane.date || 0, n: Object.keys(instantane.valeurs || {}).length };
  }

  // Registre facultatif : les clés historiques gardent leur nom, les nouvelles
  // clés doivent porter le préfixe tambour5.
  function declarer(cle, type = 'json') {
    if (typeof cle !== 'string' || !cle.startsWith('tambour5.')) {
      signaler(new Error('clé de stockage sans préfixe tambour5. : ' + cle));
      return false;
    }
    if (type !== 'json' && type !== 'texte') {
      signaler(new Error('type de stockage inconnu pour ' + cle + ' : ' + type));
      return false;
    }
    registre.set(cle, type);
    return true;
  }

  // Registre des clés existantes. Les fichiers gardent leurs constantes locales
  // pour un diff minimal, mais toute nouvelle clé passe par declarer().
  const CLEFS = Object.freeze({
    'tambour5.audio.test': 'json',
    'tambour5.dev.couleurs': 'json',
    'tambour5.dev.fonts': 'json',
    'tambour5.dev.journal': 'json',
    'tambour5.dev.learnLock': 'json',
    'tambour5.dev.petitsGraphs': 'texte',
    'tambour5.dev.surveille': 'texte',
    'tambour5.dev.suspects': 'json',
  'tambour5.dj': 'texte',
  'tambour5.dj.v3': 'texte',
  'tambour5.dj.v2': 'texte',
    'tambour5.dj.v1': 'json',
    'tambour5.duo': 'json',
    'tambour5.eco': 'texte',
    'tambour5.faceplate.cadres': 'json',
    'tambour5.faceplate.mode': 'texte',
    'tambour5.faceplate.temps': 'texte',
    'tambour5.interface.v1': 'json',
    'tambour5.latence.v3': 'texte',
    'tambour5.link': 'json',
    'tambour5.mapping.v1': 'json',
    'tambour5.metal': 'texte',
    'tambour5.midi': 'texte',
    'tambour5.niveau': 'texte',
    'tambour5.niveau.mesure': 'json',
    'tambour5.p4mode.repare': 'texte',
    'tambour5.p4propose': 'texte',
    'tambour5.parole.voix': 'json',
    'tambour5.qualite': 'texte',
    'tambour5.reglages.snapshot': 'json',
    'tambour5.regulateur': 'texte',
    'tambour5.role': 'texte',
    'tambour5.rotation.v1': 'texte',
    'tambour5.sansdeco': 'texte',
    'tambour5.signature': 'texte',
    'tambour5.clavier.v1': 'json',
    'tambour5.skin': 'texte',
    'tambour5.smart.alias': 'json',
    'tambour5.sons.v1': 'json',
    'tambour5.tampon.vu': 'texte',
    'tambour5.v1': 'json'
  });
  for (const [cle, type] of Object.entries(CLEFS)) registre.set(cle, type);

  // [RÉGLAGES] restauration synchrone, avant tout autre script : les modules qui lisent leurs
  // réglages au chargement (fréquence/tampon, Link, audio, interface) trouvent l'état sauvegardé.
  try {
    const brut = disponible() ? localStorage.getItem(SNAP) : null;
    if (brut) {
      let o = null;
      try { o = JSON.parse(brut); } catch (e) { try { localStorage.removeItem(SNAP); } catch (e2) { /* rien */ } }
      if (o) {
        if (o.genere === 'tambour5-reglages' && o.version === 1 && o.valeurs && typeof o.valeurs === 'object') {
          let ok = true;
          for (const cle of Object.keys(o.valeurs)) {
            const v = o.valeurs[cle];
            if (!estReglage(cle) || typeof v !== 'string') continue;
            try { localStorage.setItem(cle, v); }
            catch (e) { signaler(e); ok = false; break; }
          }
          if (ok) { instantane = o; instantaneActif = true; }
        } else { try { localStorage.removeItem(SNAP); } catch (e) { /* rien */ } }
      }
    }
  } catch (e) { signaler(e); }

  return {
    CLEFS, lireTexte, ecrireTexte, lireJson, ecrireJson, retirer, declarer,
    reglagesSauver, reglagesRestaurer, reglagesEtat,
    cles: () => Array.from(registre.keys())
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = STORE;
