#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR — contrôles des correctifs iPad Air 2 du rapport audio.
 * Le morceau réel 04-contexte-audio est chargé en VM pour vérifier les préférences au premier lancement.
 * Usage : node outils/tester-correctifs-ipad.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const source = lire('sources/moteur/04-contexte-audio.js');

function chargerContexte(stockage, devInfo) {
  const ctx = vm.createContext({
    console, Math, JSON, Object, Array, Set, Map, Float64Array, Float32Array, DataView, ArrayBuffer, NV: 8,
    STORE: { lireTexte: (k) => (k in stockage ? stockage[k] : null), ecrireTexte: (k, v) => { stockage[k] = String(v); } },
    performance: { now: () => 0 }, setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {},
    window: { Capacitor: { Plugins: { TambourNatif: { devInfo } } } }
  });
  ctx.globalThis = ctx;
  vm.runInContext(source, ctx, { filename: 'sources/moteur/04-contexte-audio.js' });
  return ctx;
}

(async () => {
  // B2 : l'Air 2 sans aucune préférence enregistrée reçoit BASSE + latence large.
  for (const modele of ['iPad5,3', 'iPad5,4']) {
    const s = {};
    const c = chargerContexte(s, async () => ({ modele }));
    assert.strictEqual(await vm.runInContext('preparerDefautsAppareil()', c), true, modele + ' : réglages posés');
    assert.strictEqual(s['tambour5.qualite'], 'basse', modele + ' : qualité BASSE');
    assert.strictEqual(s['tambour5.latence.v3'], 'large', modele + ' : latence LARGE');
    assert.strictEqual(s['tambour5.air2'], '1', modele + ' : profil global mémorisé');
    assert.strictEqual(vm.runInContext('AIR2', c), true, modele + ' : budget global actif dans la session');
  }

  // Un choix valide, qualité comme latence, n'est jamais écrasé.
  {
    const s = { 'tambour5.qualite': 'moyenne', 'tambour5.latence.v3': 'stable' };
    const c = chargerContexte(s, async () => ({ modele: 'iPad5,3' }));
    assert.strictEqual(await vm.runInContext('preparerDefautsAppareil()', c), false, 'aucune préférence modifiée');
    assert.strictEqual(s['tambour5.qualite'], 'moyenne');
    assert.strictEqual(s['tambour5.latence.v3'], 'stable');
    assert.strictEqual(s['tambour5.air2'], '1', 'le profil global est indépendant du choix qualité/latence');
  }
  {
    const s = { 'tambour5.qualite': 'haute' };
    const c = chargerContexte(s, async () => ({ modele: 'iPad5,4' }));
    await vm.runInContext('preparerDefautsAppareil()', c);
    assert.strictEqual(s['tambour5.qualite'], 'haute', 'qualité choisie conservée');
    assert.strictEqual(s['tambour5.latence.v3'], 'large', 'seule la latence absente reçoit la valeur Air 2');
  }
  {
    const s = { 'tambour5.eco': '0' };
    const c = chargerContexte(s, async () => ({ modele: 'iPad5,3' }));
    await vm.runInContext('preparerDefautsAppareil()', c);
    assert.strictEqual(s['tambour5.qualite'], undefined, 'un ancien choix ÉCO = NON est respecté');
    assert.strictEqual(s['tambour5.latence.v3'], 'large', 'la latence absente est complétée');
  }
  {
    const s = {};
    const c = chargerContexte(s, async () => ({ modele: 'iPad13,1' }));
    assert.strictEqual(await vm.runInContext('preparerDefautsAppareil()', c), false);
    assert.deepStrictEqual(s, {}, 'aucun autre modèle ne reçoit de valeur Air 2');
  }
  {
    const s = {};
    const c = chargerContexte(s, async () => { throw new Error('pont natif absent'); });
    assert.strictEqual(await vm.runInContext('preparerDefautsAppareil()', c), false);
    assert.deepStrictEqual(s, {}, 'une erreur de détection laisse les réglages par défaut historiques');
  }

  // [FRÉQUENCE] le graphe Web Audio est fixé à 48 000 Hz sur tous les iPad, quelle que soit la fréquence matérielle.
  {
    const c = chargerContexte({}, async () => ({}));
    for (const freq of [22050, 44100, 48000, 0]) {
      c.UI = { tamponInfo: { frequence: freq } };
      const o = JSON.parse(vm.runInContext('ECO=false; JSON.stringify(optionsContexte())', c));
      assert.strictEqual(o.latencyHint, 'balanced', 'préférence de latence conservée');
      assert.strictEqual(o.sampleRate, 48000, 'graphe fixe 48 000 Hz (matériel ' + freq + ' Hz)');
    }
    const o = JSON.parse(vm.runInContext('ECO=true; JSON.stringify(optionsContexte())', c));
    assert.strictEqual(o.latencyHint, 'playback', 'mode ÉCO : latence large conservée');
    assert.strictEqual(o.sampleRate, 48000, 'mode ÉCO : graphe fixe 48 000 Hz');
    c.UI = { tamponInfo: { frequence: 22050 } };
    assert.strictEqual(vm.runInContext('frequenceSortieNative()', c), 22050, 'fréquence matérielle relue pour l’affichage');
    c.UI = { tamponInfo: { frequence: 44100 } };
    assert.strictEqual(vm.runInContext('optionsContexte().sampleRate', c), 48000, 'un autre iPad garde le graphe à 48 000 Hz');
    c.UI = null;
    assert.strictEqual(vm.runInContext('frequenceSortieNative()', c), 0, 'absence de pont natif gérée');
    c.UI = { tamponInfo: { frequence: 123 } };
    assert.strictEqual(vm.runInContext('frequenceSortieNative()', c), 0, 'fréquence hors plage refusée');
  }

  // Ordre de démarrage : la détection doit précéder le tampon natif et init(), qui relit la qualité.
  const ui = lire('interface/ui-base.js');
  const debut = ui.indexOf('async function start()'), appel = ui.indexOf('preparerDefautsAppareil', debut);
  assert.ok(appel > debut, 'ui-base doit appeler la détection Air 2 au démarrage');
  assert.ok(appel < ui.indexOf('await tampon()', debut), 'détection avant tampon()');
  assert.ok(appel < ui.indexOf('await TB.init()', debut), 'détection avant init()');
  const finStart = ui.indexOf('function sessFix()', debut), blocStart = ui.slice(debut, finStart > debut ? finStart : undefined);
  const posSession = blocStart.indexOf('TB.sessionLecture'), posTampon = blocStart.indexOf('await tampon()'), posInit = blocStart.indexOf('await TB.init()');
  assert.ok(posSession > 0 && posSession < posTampon, 'session « playback » posée avant la lecture de la fréquence native');
  assert.ok(posTampon < posInit, 'fréquence native relue avant la création du contexte');
  assert.ok(source.includes('new AC(optionsContexte())'), 'init crée le contexte avec le graphe fixe 48 000 Hz');
  assert.ok(source.includes('new AC({sampleRate:FREQ_GRAPHE})'), 'repli sur la même fréquence si la première création échoue');
  assert.ok(source.includes('co.sampleRate=FREQ_GRAPHE') && source.includes('const FREQ_GRAPHE=48000'), 'la fréquence du graphe est une constante partagée à 48 000 Hz');

  // B3+B6 : le graphe temps réel reçoit la qualité choisie et les plans sont filtrés avant montage.
  assert.ok(source.includes("const moteur=new TA.Moteur(c,{qualite:horsLigne?'haute':QN[QUAL]})"), 'B3 : la qualité réelle est transmise au moteur');
  assert.ok(source.includes("const plan=DJ_ON&&typeof TA.plan.avecDJ==='function'?TA.plan.avecDJ():TA.plan.standard()"), 'B6 : plan standard sans DJ');
  assert.ok(source.includes('plan.noeuds=plan.noeuds.filter'), 'B6 : nœuds morts retirés');
  assert.ok(source.includes('plan.liens=plan.liens.filter'), 'B6 : liens morts retirés');

  // B7 : réponse de réverbe différée, tableau de coefficients réutilisé dans le mixeur.
  assert.ok(lire('sources/moteur-audio/11-traitements-reverb.js').includes('}, 180);'), 'B7 : reconstruction après 180 ms');
  const mx = lire('sources/worklet/12-mixeur.js');
  assert.ok(mx.includes('bqc(0,MX_BASS_HZ,.7,-g,this.cL)') && mx.includes('bqc(2,MX_TREBLE_HZ,.7,g,this.cH)'), 'B7 : bqc écrit dans les tableaux réutilisés');
  assert.ok(lire('sources/commun/effets-jeu.js').includes('bqc(1,3500,.7,-3*xs,pe)'), 'B7 : bqc du DIRTY écrit dans un tableau réutilisé');

  // B7 : la réponse de réverbe n'est reconstruite qu'après 180 ms de calme, et pas après libération.
  {
    const timers = new Map(); let prochain = 1, buffers = 0;
    const TA = { parametres: { clamp: (x) => Math.max(0, Math.min(1, x)), lisser() {} }, definir(d) { TA.def = d; } };
    const vctx = vm.createContext({
      console, Math, Float32Array, Float64Array, Object,
      TB_AUDIO: TA, OfflineAudioContext: undefined,
      setTimeout: (f, ms) => { const id = prochain++; timers.set(id, { f, ms }); return id; },
      clearTimeout: (id) => timers.delete(id)
    });
    vctx.globalThis = vctx;
    vm.runInContext(lire('sources/moteur-audio/11-traitements-reverb.js'), vctx, { filename: '11-traitements-reverb.js' });
    const n = () => ({ connect() {}, disconnect() {} });
    const fc = {
      sampleRate: 48000, currentTime: 0,
      createGain: () => Object.assign(n(), { gain: { value: 0 } }),
      createBiquadFilter: () => Object.assign(n(), { type: '', frequency: { value: 0 } }),
      createDelay: () => Object.assign(n(), { delayTime: { value: 0 } }),
      createConvolver: () => Object.assign(n(), { buffer: null }),
      createBuffer: (ch, len, sr) => { buffers++; return { getChannelData: () => new Float32Array(len) }; }
    };
    const rev = TA.def.creer(fc, { qualite: 'basse', params: { size: 0.45, damp: 0.5, pre: 0.15, ret: 0.35 } });
    assert.strictEqual(buffers, 1, 'réverbe : réponse initiale construite');
    rev.regler('size', 0.9);
    assert.strictEqual(buffers, 1, 'B7 : aucun recalcul immédiat au geste SIZE');
    assert.ok([...timers.values()].every((t) => t.ms === 180), 'B7 : un minuteur de 180 ms est armé');
    rev.regler('damp', 0.2);
    assert.strictEqual(timers.size, 1, 'B7 : un nouveau geste annule la demande précédente');
    const t = [...timers.values()][0]; timers.clear(); t.f();
    assert.strictEqual(buffers, 2, 'B7 : la réponse est reconstruite après le délai');
    rev.regler('size', 0.2);
    rev.liberer();
    assert.strictEqual(timers.size, 0, 'B7 : libérer la réverbe coupe le minuteur en attente');
    assert.strictEqual(buffers, 2, 'B7 : aucune reconstruction après libération');
  }

  console.log('✓ correctifs iPad : détection Air 2 sans écrasement, graphe ÉCO, budget global et optimisations B7');
})().catch((e) => { console.error(e); process.exit(1); });
