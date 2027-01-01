/* ===================== noyau/contexte.js ===================== */
/* TAMBOUR — moteur audio isolé · CONTEXTE AUDIO
 *
 * Un seul endroit décide de la qualité et de la latence. Le reste du moteur reçoit
 * un contexte déjà réglé, exactement comme le faisait init() dans 04-audio.js.
 *
 * Qualités (comme l'application) :
 *   'basse'   → fréquence réelle de l'iPad, tampon « playback », drive sans suréchantillonnage,
 *               réverbération courte, 4 voix par synthé (iPad anciens)
 *   'moyenne' → fréquence réelle de l'iPad, tampon « balanced », 8 voix par synthé
 *   'haute'   → fréquence réelle de l'iPad, tampon « balanced »
 *
 * Licence : GPL-3.0 (voir CREDITS.md).
 */
(function (G) {
  'use strict';
  const TA = G.TB_AUDIO = G.TB_AUDIO || {};

  const QUALITES = Object.freeze(['basse', 'moyenne', 'haute']);
  const LATENCES = Object.freeze({ min: 0, normale: 'interactive', stable: 'balanced', large: 'playback' });

  function qualite(nom) {
    const i = QUALITES.indexOf(nom);
    return i < 0 ? 'haute' : QUALITES[i];
  }

  function optionsQualite(nom) {
    const q = qualite(nom);
    return {
      nom: q,
      eco: q === 'basse',
      moyenne: q === 'moyenne',
      sampleRate: null,
      polyphonieMax: q === 'basse' ? 4 : q === 'moyenne' ? 8 : 0,
      reverberationMax: q === 'basse' ? 1.6 : q === 'moyenne' ? 3 : 0,
      surEchantillonnage: q !== 'basse',
    };
  }

  function creerContexte(opts) {
    opts = opts || {};
    if (opts.contexte) return opts.contexte;
    const AC = G.AudioContext || G.webkitAudioContext;
    if (!AC) throw new Error('AudioContext indisponible : moteur audio impossible');
    const latence = opts.latenceHint || (LATENCES[opts.latence] != null ? LATENCES[opts.latence] : 'balanced');
    // un taux explicite reste possible pour les essais/rendus ; en direct, aucun taux n'est
    // imposé : Web Audio suit la fréquence réelle de l'iPad
    const taux = opts.sampleRate || null;
    const reglages = {};
    if (latence) reglages.latencyHint = latence;
    if (taux) reglages.sampleRate = taux;
    try { return new AC(reglages); }
    catch (e) {
      // certains navigateurs refusent un taux ou une latence : on retombe sur le défaut
      try { return new AC(latence ? { latencyHint: latence } : {}); }
      catch (e2) { return new AC(); }
    }
  }

  function creerContexteHorsLigne(secondes, opts) {
    opts = opts || {};
    const OAC = G.OfflineAudioContext || G.webkitOfflineAudioContext;
    if (!OAC) throw new Error('OfflineAudioContext indisponible : rendu impossible');
    const sr = opts.sampleRate || 48000;
    return new OAC(2, Math.max(1, Math.ceil(secondes * sr)), sr);
  }

  TA.contexte = Object.freeze({
    QUALITES, LATENCES, qualite, optionsQualite, creerContexte, creerContexteHorsLigne,
    estHorsLigne: (c) => !!(G.OfflineAudioContext && c instanceof G.OfflineAudioContext),
  });
})(globalThis);
