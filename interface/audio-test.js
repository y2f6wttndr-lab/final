/* TAMBOUR·5 — BANC D'ESSAI AUDIO (RÉGLAGES › DÉVELOPPEUR)
 *
 * Affiche la fréquence, le tampon et les latences RÉELLEMENT accordés par iOS/WebKit.
 * Le graphe Web Audio est fixé à 48 000 Hz (identique sur tous les iPad) ; le tampon est
 * demandé en échantillons dans RÉGLAGES › AUDIO et iOS/WebKit décide de la valeur accordée.
 * Le banc lit et vérifie la cohérence entre le contexte Web Audio et la sortie native.
 *
 * Licence : GPL-3.0 (voir CREDITS.md).
 */
const AUDIOTEST = (() => {
  'use strict';
  const copier = async (t) => { try { await navigator.clipboard.writeText(t); return true; } catch (e) { const z = document.createElement('textarea'); z.value = t; z.style.position = 'fixed'; z.style.opacity = '0'; document.body.append(z); z.select(); let ok = false; try { ok = document.execCommand('copy'); } catch (x) { ok = false; } z.remove(); return ok; } };
  const ms = (x) => (x == null ? '—' : (+x).toFixed(1).replace('.', ',') + ' ms');

  function panel(K) {
    const { h, toast } = UI;
    const etat = h('span', { class: 'rtxt' }, '');
    const detail = h('span', { class: 'rtxt' }, 'LECTURE…');
    const mesure = async () => {
      if (!window.TB || !TB.ctx) { toast('DÉMARREZ LE SON D’ABORD'); return; }
      if (typeof DEV === 'undefined' || !DEV.tests || !DEV.tests.lecture) { toast('OUTILS DÉVELOPPEUR ABSENTS'); return; }
      etat.textContent = 'TEST 10 S…';
      try {
        const R = await DEV.tests.lecture(10, (s) => { etat.textContent = s; }, 'TAMPON RÉEL');
        etat.textContent = R && R.notesJouees != null ? 'NOTES ' + R.notesJouees + ' · RETARD ' + R.notesEnRetard + ' · TROUS ' + (R.trousParSeconde != null ? R.trousParSeconde : '?') + '/s' : 'TEST TERMINÉ';
      } catch (e) { etat.textContent = 'ÉCHEC : ' + (e.message || e); }
    };
    const rapport = async () => {
      if (typeof TB === 'undefined' || !TB.ctx) { toast('DÉMARREZ LE SON D’ABORD'); return; }
      const c = TB.ctx;
      let appareil = null;
      try { if (typeof DEV !== 'undefined' && DEV.tests && DEV.tests.appareil) appareil = await DEV.tests.appareil(); } catch (e) { appareil = { erreur: e.message }; }
      const i = UI.tamponInfo || {};
      const R = {
        format: 'tambour5-audio-test', version: 2, date: new Date().toISOString(),
        // [FRÉQUENCE · TAMPON] graphe fixé à 48 000 Hz ; le tampon est demandé en échantillons et la valeur
        // réellement accordée par iOS/WebKit se lit dans « tampon » et « contexte ».
        demande: { frames: i.demandeFrames != null ? i.demandeFrames : null, ms: i.demande != null ? i.demande : null },
        tampon: UI.tamponInfo || null,
        contexte: c ? { frequence: c.sampleRate, etat: c.state, latenceBaseMs: c.baseLatency ? +(c.baseLatency * 1000).toFixed(1) : null, latenceSortieMs: c.outputLatency ? +(c.outputLatency * 1000).toFixed(1) : null } : null,
        qualite: TB.qualite ? TB.qualite.idx() : null,
        pistes: TB.pistes ? TB.pistes.actives : null,
        appareil: appareil || navigator.userAgent, ecran: screen.width + '×' + screen.height,
        tamponVu: i.obtenu != null ? i.obtenu : null
      };
      const ok = await copier(JSON.stringify(R, null, 2)); toast(ok ? 'RAPPORT COPIÉ' : 'COPIE IMPOSSIBLE');
    };
    K.live(() => {
      const i = UI.tamponInfo, c = typeof TB !== 'undefined' ? TB.ctx : null;
      const sortie = i && i.frequence ? Math.round(i.frequence) : null;
      const ctxFreq = c ? Math.round(c.sampleRate) : null;
      const obtenu = i && i.obtenu != null ? ms(i.obtenu) + (i.obtenuFrames != null ? ' · ' + i.obtenuFrames + ' ÉCH.' : '') + (sortie ? ' @ ' + sortie + ' HZ' : '') : '—';
      const base = c && c.baseLatency ? ms(c.baseLatency * 1000) : '—';
      const sort = c && c.outputLatency ? ms(c.outputLatency * 1000) : '—';
      const ecart = ctxFreq && sortie && ctxFreq !== sortie ? ' · ÉCART : WEB AUDIO ' + ctxFreq + ' HZ ≠ SORTIE ' + sortie + ' HZ' : '';
      const s = 'RÉEL · ' + (i && i.demandeFrames != null ? 'DEMANDÉ ' + i.demandeFrames + ' ÉCH. · ' : '') + 'TAMPON ' + obtenu + ' · BASE ' + base + ' · SORTIE ' + sort + ecart;
      if (detail.textContent !== s) detail.textContent = s;
    });
    return [
      K.line('RÉEL', detail),
      h('p', { class: 'rnote' }, 'LE GRAPHE WEB AUDIO EST FIXÉ À 48 000 Hz (RÉÉCHANTILLONNÉ PAR WEBKIT SI LA SORTIE DIFFÈRE). LE TAMPON EST DEMANDÉ EN ÉCHANTILLONS DANS RÉGLAGES › AUDIO : iOS/WebKit DÉCIDE ET L’APP LIT LA VALEUR RÉELLE (TAMPON OBTENU, SORTIE, LATENCES).'),
      K.line('MESURE', K.btn('TEST 10 S', mesure), K.btn('COPIER LE RAPPORT', rapport), K.btn('PAGE AUTONOME', () => { location.href = 'audiotester.html'; }), etat),
      h('p', { class: 'rnote' }, 'LE TEST MESURE LES NOTES EN RETARD ET LES TROUS. IL NE CHANGE AUCUN RÉGLAGE. UN ÉCART EST SIGNALÉ SI LE CONTEXTE WEB AUDIO ET LA SORTIE NATIVE N’ONT PAS LA MÊME FRÉQUENCE.')
    ];
  }
  return { panel };
})();
