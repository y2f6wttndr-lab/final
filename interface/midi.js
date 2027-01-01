/* TAMBOUR·5 — interface MIDI : entrées/sorties, routage polyphonique, MIDI learn, SMC-Mixer. L'interface ouvre elle-même l'accès MIDI (jamais deux fois).
 * Un appareil multiport reste un seul appareil : un geste n'est pris que sur le premier port qui l'envoie, les voyants partent sur toutes ses sorties.
 * Ordre : horloge/système, apprentissage, affectations apprises, SMC-Mixer, jeu. Notes tenues et contrôleurs suivis par source ; note-off toujours vers la piste du note-on. Licence GPL-3.0. */
const MIDI = (() => {
  'use strict';
  const NOTEMAP = { 35: 0, 36: 0, 41: 1, 43: 1, 45: 1, 47: 1, 48: 1, 50: 1, 37: 2, 38: 2, 39: 2, 40: 2, 42: 3, 44: 3, 46: 3, 49: 3, 51: 3, 52: 4, 53: 5, 54: 6, 55: 7 };
  const clamp = TBX.clamp;
  const M = {
    acc: null, ok: false, status: navigator.requestMIDIAccess ? 'MIDI inactif · touchez ACTIVER' : 'Web MIDI indisponible sur ce navigateur (Safari, iPad, iPhone). Tout reste jouable au doigt.',
    ins: [], outs: [], maps: [], learn: null, tail: null, mon: [], monRev: 0, clock: 0, clockFollow: 0, act: {}, smcSeen: false, navLearn: null, monOn: false, off: false,
    // [SYNCHRO] verrou d'horloge : en SYNCHRO MIDI + rôle ESCLAVE, une seule source commande le tempo et le transport.
    syncSource: '', syncSourceName: '', syncLastPulse: 0
  };
  // [ACTIVITÉ MIDI] compteurs et date du dernier message par appareil, relevés avant routage (M.act reste réservé au jeu).
  const TRAFIC = new Map();
  function trafic(pk) { let t = TRAFIC.get(pk); if (!t) { t = { rx: -1e9, tx: -1e9, rxN: 0, txN: 0 }; TRAFIC.set(pk, t); } return t; }
  function noterTrafic(pk, sens) { const t = trafic(pk); t[sens] = performance.now(); t[sens + 'N']++; }
  let clockTimer = 0;
  let followCache = null;
  const VERROU_SILENCE_MS = 1000;
  // [SYNC & MIDI] modèle 4 : EXT (suivre une horloge) + source choisie ; SYNC OUT est une permission
  // par port (cfg(phys).out.sync). Plus de rôle global, plus de clockIn/clockOut.
  const syncVal = () => (typeof ST !== 'undefined' && ST.sync) ? ST.sync : null;
  const extArme = () => !!(syncVal() && syncVal().ext);
  const sourceExt = () => { const s = syncVal(); return s && typeof s.extSource === 'string' ? s.extSource : ''; };
  // Un port n'est suivi que s'il est la source EXT choisie ET que sa case SYNC d'entrée est cochée.
  const suitHorloge = () => {
    if (!extArme() || !M.ok || M.off) return false;
    const src = sourceExt();
    return !!src && !!(cfg(src).in && cfg(src).in.sync);
  };
  // source phys du port (même identité que les appareils et ST.ctrls) ; repli port.id pour les bancs d'essai.
  const sourceCle = (x) => (x && (x.phys || (x.port && x.port.id) || x.key)) || '';
  const nomSource = (x) => (x && (x.label || x.name || (x.port && x.port.name))) || sourceCle(x);
  function libererSource() { M.syncSource = ''; M.syncSourceName = ''; M.syncLastPulse = 0; }
  function verrouExpire(now) { if (M.syncSource && now - M.syncLastPulse > VERROU_SILENCE_MS) libererSource(); }
  // Une horloge entrante est-elle l'autorité verrouillée de TAMBOUR ? (SYNCHRO MIDI + impulsion récente)
  function verrouActif() { if (!suitHorloge()) return false; verrouExpire(performance.now()); return !!M.syncSource && M.syncSource === sourceExt(); }
  function rafraichirSuivi() {
    const suivre = suitHorloge();
    if (suivre !== followCache) { followCache = suivre; try { TB.ext.follow(suivre); TB.sync.set('midi', suivre); } catch (e) { /* moteur pas prêt */ } }
    if (!suivre) libererSource();
  }
  function couperSuivi() {
    libererSource();
    if (followCache === false) return;
    followCache = false;
    try { TB.ext.follow(false); TB.sync.set('midi', false); } catch (e) { /* rien */ }
  }
  const abonnesNote = new Set();
  function disponibleMIDI() { return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function'; }
  function sourceMIDI() {
    const T = (typeof window !== 'undefined') ? window.TambourMIDI : null;
    if (T && (T.mode === 'natif' || T.mode === 'pont')) return 'natif';
    return disponibleMIDI() ? 'web' : 'aucun';
  }
  function notifierNote(ev) {
    if (!abonnesNote.size) return;
    for (const f of Array.from(abonnesNote)) {
      try { f(ev); }
      catch (e) {
        if (globalThis.journal && globalThis.journal.avertir) globalThis.journal.avertir('midi-abonnes', e);
        else if (typeof console !== 'undefined' && console.error) console.error(e);
      }
    }
  }
  function relacherNote(o) {
    if (!abonnesNote.size) return;
    notifierNote({ on: false, piste: o.i, note: o.n, vel: o.v || 0, midi: o.midi, canal: o.canal });
  }
  const owner = new Map();        // 'entrée:canal:note' → { i, n }
  const src = new Map();          // 'entrée:canal' → { sus, susT:Set, pb, mw, pbT:Set, mwT:Set }
  const SMC = { fader: [], vpot: [] };
  for (let n = 0; n < 8; n++) { SMC.fader.push({ type: 'pb', mode: 'abs', min: 0, max: 1, pickup: true }); SMC.vpot.push({ type: 'cc', mode: 'rel1', min: 0, max: 1, acc: 0 }); }
  // ---------- accès aux ports ----------
  async function enable() {
    if (!navigator.requestMIDIAccess) { M.status = 'Web MIDI indisponible sur ce navigateur (Safari, iPad, iPhone). Tout reste jouable au doigt.'; CTRL.emit('midi'); return false; }
    if (M.acc) { M.off = false; M.ok = true; bind(); return true; }
    try { M.acc = await navigator.requestMIDIAccess({ sysex: false }); }
    catch (e) { M.status = 'Accès MIDI refusé (' + (e && e.name || e) + ')'; CTRL.emit('midi'); return false; }
    M.acc.onstatechange = () => bind();
    M.off = false; M.ok = true; bind(); return true;
  }
  // [MIDI ON/OFF] coupe l'écoute et l'émission par l'interface MIDI ; l'accès Web MIDI reste acquis, enable() rebranche tout.
  function disable() {
    if (!M.off) {
      const was = M.ok;
      M.off = true; M.ok = false;
      if (was) {
        panic();                      // relâche les notes et contrôleurs tenus par un appareil MIDI
        couperSuivi();
        clockOutStop(true);
      }
    }
    M.status = 'MIDI éteint';
    CTRL.emit('midi');
  }
  async function setEnabled(on) { if (on) return enable(); disable(); return true; }
  // ---------- ports et appareils ----------
  // nom de l'appareil sans le numéro de port : « MIDIIN2 (SMC-Mixer) », « SMC-Mixer Port 2 », « SMC-Mixer MIDI 2 », « SMC-Mixer:SMC-Mixer MIDI 1 20:0 » → smc-mixer
  const norm = (n) => String(n || '').replace(/^MIDI(IN|OUT)\d*\s*\(/i, '').replace(/\)$/, '').replace(/\s+\d+:\d+$/, '').replace(/^([^:]+):\s*\1/, '$1')
    .replace(/\s*(port|midi)\s*\d+$/i, '').replace(/\s*(IN|OUT|INPUT|OUTPUT)$/i, '').trim().toLowerCase();
  const clean = (n) => String(n || '').replace(/^MIDI(IN|OUT)\d*\s*\(/i, '').replace(/\)$/, '').trim();
  function keyed(list) {
    const seen = {};
    return list.map((p) => {
      const n = p.name || 'MIDI'; seen[n] = (seen[n] || 0) + 1; const dup = seen[n] > 1 ? ' #' + seen[n] : '';
      return { port: p, key: n + dup, name: n, phys: norm(n) + dup, label: clean(n) + dup };
    });
  }
  function isSmcName(name) { const o = ST.smcNames && ST.smcNames[name]; return o != null ? !!o : /smc/i.test(name); }
  function bind() {
    if (!M.acc || M.off) return;
    const ins = [], outs = [];
    M.acc.inputs.forEach((p) => { if (p.state !== 'disconnected') ins.push(p); });
    M.acc.outputs.forEach((p) => { if (p.state !== 'disconnected') outs.push(p); });
    M.ins = keyed(ins); M.outs = keyed(outs);
    // [SYNCHRO] la source qui fournissait l'horloge MIDI vient d'être débranchée : le verrou tombe aussitôt.
    if (M.syncSource && !M.ins.some((x) => sourceCle(x) === M.syncSource)) libererSource();
    const seen = new Set();
    for (const x of M.ins) {
      if (ST.ctrls && ST.ctrls[x.key] && !ST.ctrls[x.phys]) ST.ctrls[x.phys] = ST.ctrls[x.key];   // réglages d'avant (rangés par port)
      cfg(x.phys); dev(x); seen.add(x.phys);
      x.port.onmidimessage = (e) => onMsg(e.data, x, e.timeStamp);
    }
    // un appareil « sortie seule » doit aussi figurer dans la liste (ON/OFF, IN/OUT par appareil)
    for (const o of M.outs) { if (!devs.has(o.phys)) dev(o); seen.add(o.phys); }
    for (const k of [...devs.keys()]) if (!seen.has(k) && !devs.get(k).virtuel) { devs.delete(k); TRAFIC.delete(k); }   // appareils virtuels gardés
    for (const d of devs.values()) {
      d.ins = M.ins.filter((x) => x.phys === d.key); d.outs = M.outs.filter((o) => o.phys === d.key);
      d.smc = isSmcDev(d.key); d.own.clear(); d.leds.clear();
    }
    const had = M.smcSeen; M.smcSeen = [...devs.values()].some((d) => d.smc && cfg(d.key).in.remote);
    if (!had && M.smcSeen && ST.smcProfile && (ST.ledMode || 'notes') === 'notes' && typeof UI !== 'undefined' && UI.toast)
      setTimeout(() => UI.toast('SMC-MIXER BRANCHÉ · BOUGEZ CHAQUE FADER UNE FOIS : SON VOYANT CLIGNOTERA À CHAQUE NOTE DE LA PISTE'), 600);
    if (ST.autoSmc && had !== M.smcSeen) { ST.smc = M.smcSeen ? 'branche' : 'ecran'; CTRL.emit('state', 'smc'); }
    const nd = [...devs.values()].filter((d) => !d.virtuel).length;
    M.status = 'MIDI actif · ' + (nd ? nd + ' appareil' + (nd > 1 ? 's' : '') : 'aucun appareil branché');
    // les notes des appareils débranchés sont relâchées (clé : appareil:canal:note)
    for (const [k, o] of owner) { const dk = k.split(':').slice(0, -2).join(':'), dv = devs.get(dk); if (!seen.has(dk) && !(dv && dv.virtuel)) { TB.noteOff(o.i, o.n); relacherNote(o); owner.delete(k); } }
    syncLeds(); CTRL.emit('midi'); clockOutRefresh();
  }
  // ---------- routage (comme le moteur) ----------
  function route(ch, note, tg) {
    const Mi = TB.S.midi;
    if (ch === Mi.drumCh && NOTEMAP[note] != null) return { i: NOTEMAP[note], gm: 1 };
    if (tg != null && tg >= 0 && tg < 8) return { i: tg };
    if (Mi.mode === 1 && ch >= 1 && ch <= 8) return { i: ch - 1 };
    // [PISTE CHOISIE] la sélection affichée fait foi : une rangée de la matrice COUCHES/SEQ ou un chargement
    // de projet peut changer ST.sel sans repasser par CTRL.select ; on ne dépend plus de Mi.target seul.
    return { i: (typeof ST !== 'undefined' && ST && ST.sel != null) ? (ST.sel | 0) : Mi.target };
  }
  function state(k) { let s = src.get(k); if (!s) { s = { sus: 0, susT: new Set(), pb: 0, mw: 0, pbT: new Set(), mwT: new Set() }; src.set(k, s); } return s; }
  // ---------- réception ----------
  function onMsg(data, x, ts) {
    if (M.off) return;
    // [TRACK / SYNC / REMOTE] permissions d'entrée par appareil : une case décochée coupe
    // le consommateur correspondant sans débrancher l'appareil. Aucune case = rien ne passe.
    const cleIn = kOf(x);
    const c0 = cfg(cleIn);
    const pIn = c0.in;
    if (!pIn || (!pIn.track && !pIn.sync && !pIn.remote)) return;
    noterTrafic(cleIn, 'rx');   // avant tout routage : l'indicateur voit aussi les messages absorbés par NET.recv et les horloges
    const s = data[0];
    // [MACKIE ÉTENDU] le nouveau pupitre Pi n'utilise que ce SysEx dédié ; les SMC-Mixer et autres appareils ne l'émettent pas.
    if (s === 0xF0) { if (pIn.remote && typeof MACKIE_EXT !== 'undefined' && MACKIE_EXT.recv(data, x)) return; }
    rafraichirSuivi();
    const receive = suitHorloge();
    const src = sourceCle(x);
    const source = sourceExt();
    const now = performance.now();
    if (s >= 0xF8) {
      if (s === 0xF8) {
        M.clock++;
        if (!receive || !pIn.sync || src !== source) return;
        verrouExpire(now);
        if (!M.syncSource) { if (!src) return; M.syncSource = src; M.syncSourceName = nomSource(x); if (!TB.playing) TB.ext.start(); }   // 1re impulsion d'un maître : verrou + joint un maître qui joue déjà
        if (M.syncSource !== src) return;
        M.syncLastPulse = now; M.clockFollow++; TB.ext.pulse(ts); return;
      }
      if (!receive || !pIn.sync || src !== source) return; verrouExpire(now);
      // FA/FB/FC ouvrent eux-mêmes le verrou : après une pause le FA de la source n'est plus ignoré.
      if (!M.syncSource) { M.syncSource = src; M.syncSourceName = nomSource(x); } if (!M.syncSource || M.syncSource !== src) return; M.syncLastPulse = now;
      if (s === 0xFA) TB.ext.start(); else if (s === 0xFB) TB.ext.cont(); else if (s === 0xFC) TB.ext.stop(); return;
    }
    // position de morceau (F2, en double croches) et choix de séquence (F3, 1–64) : source EXT verrouillée uniquement
    if (receive && pIn.sync && src === source && (s === 0xF2 || s === 0xF3)) {
      verrouExpire(now);
      if (M.syncSource === src) {
        if (s === 0xF2 && data.length >= 3) TB.ext.spp(((data[2] & 127) << 7) | (data[1] & 127));
        else if (s === 0xF3 && data.length >= 2 && (data[1] & 127) < 64) CTRL.fire('seqslot:' + (data[1] & 127));
      }
      return;
    }
    if (s >= 0xF0 || data.length < 2) return;
    // [CONTRÔLEUR CLASSIQUE] un appareil réglé « classique » ne parle pas la table TAMBOUR : ses notes et CC suivent
    // le chemin ordinaire (jeu, LEARN, affectations), exactement comme un clavier ou un SMC. C'est ce qui permet
    // d'utiliser le réseau du Pi comme un contrôleur ordinaire tout en jouant du MPK ou du clavier de l'app.
    const xk = kOf(x), cx = cfg(xk);
    if (pIn.remote && typeof NET !== 'undefined' && !cx.classic && NET.recv(data, x)) return;   // [TÉLÉCOMMANDE] table TAMBOUR RÉSEAU (canal 16), table étendue et retour (canal 15)
    const d = dev(x), pk = d.key, c = cfg(pk), isSmc = isSmcDev(pk);
    const track = !!c.in.track, remote = !!c.in.remote;
    const st = s & 0xF0, ch = (s & 15) + 1, d1 = data[1] | 0, d2 = data.length > 2 ? data[2] | 0 : 0;
    // deux ports du même appareil : le premier port qui envoie un contrôle le garde (pas de double bascule)
    const sig = st === 0xE0 ? 'p' + ch : st === 0xB0 ? 'c' + ch + '.' + d1 : st === 0x90 || st === 0x80 ? 'n' + ch + '.' + d1 : null;
    if (sig) { const o = d.own.get(sig); if (o === undefined) d.own.set(sig, x.key); else if (o !== x.key) return; }
    let ev = null;
    if (st === 0x90 && d2 > 0) ev = { type: 'note', on: true, num: d1, val: d2 / 127, raw: d2 };
    else if (st === 0x80 || st === 0x90) ev = { type: 'note', on: false, num: d1, val: 0, raw: 0 };
    else if (st === 0xB0) ev = { type: 'cc', num: d1, val: d2 / 127, raw: d2 };
    else if (st === 0xE0) { const r = (d2 << 7) | d1; ev = { type: 'pb', num: 0, val: isSmc ? Math.min(1, r / 16256) : r / 16383, raw: r }; } // fader du SMC : 0 → 16256
    if (M.monOn) log(nomDe(d), ch, st, d1, d2);
    if (!ev) return;
    ev.pk = pk; ev.ch = ch; ev.smc = isSmc; ev.tg = c.target;
    // [ENCODEUR RELATIF] l'appareil virtuel dit lui-même que son CC est relatif (PAD K16-N3) : le LEARN n'a pas à le deviner
    if (x && x.rel) ev.rel = x.rel;
    const smcOn = isSmc && ST.smcProfile, page = smcOn ? pageOf(d) : null; ev.page = page;
    M.act[pk] = performance.now();
    if (TB.ctx && TB.ctx.state !== 'running') TB.ctx.resume().catch(() => {});
    // ---- REMOTE : apprentissage, affectations apprises, pages SMC, retours Mackie ----
    if (remote) {
      if (M.tail && sameSig(M.tail.map, ev) && performance.now() < M.tail.until) { M.tail.vals.push(ev.raw); return; }
      if (M.navLearn && navLearnCapture(pk, ev)) return;
      if (M.learn) { if (capture(ev)) return; }
      // [MATRICE · CONTEXTE] le mode ou la page vient de changer : invalider les captures douées périmées AVANT tout routage
      syncEncContext();
      // [MAPPING SMC] une affectation perso de la page (couche NORMALE ou SHIFT) passe avant les affectations
      // MIDI apprises et avant le comportement d'origine de la page. Sans affectation perso, rien ne change.
      if (smcOn && typeof PAGES !== 'undefined' && typeof PAGES.customHandles === 'function'
          && PAGES.customHandles(ev, page, ev.type === 'note' ? navName(navOf(d), ev.num) : null)) {
        if (smc(d, ev, page)) { syncLedsSoon(); return; }
      }
      const m = findMap(ev, page);
      if (m) { apply(m, ev, m.target); return; }
      // SMC : la page décide — EN PRIORITÉ sur les mappings appris pour les molettes du boîtier (CC 16–23).
      if (smcOn && smc(d, ev, page)) { syncLedsSoon(); return; }
    }
    // ---- TRACK : notes, CC, pitch bend vers les pistes ----
    if (!track) return;
    perform(ev);
  }
  // [ENTRÉES VIRTUELLES] x = { key, name, label, phys, jouer } ; données = un message MIDI (note, CC) fabriqué par entrees.js
  function inject(data, x) {
    const d = dev(x), c = cfg(d.key);
    if (!d.virtuel) {
      d.virtuel = true;
      if (c.jouer == null) { c.jouer = x.jouer ? 1 : 0; c.in.track = !!x.jouer; }
      CTRL.emit('midi');
    }
    onMsg(data, x);
  }
  // [CONTRÔLEUR SANS MIDI] déclarer l'appareil AVANT son premier geste (PAD K16-N3, manettes…) :
  // il apparaît tout de suite dans RÉGLAGES › MIDI, avec son nom et sa ligne d'affectations (LEARN).
  function virtual(x) {
    if (!x || !x.key) return '';
    const d = dev(x), c = cfg(d.key);
    if (!d.virtuel) { d.virtuel = true; if (c.jouer == null) { c.jouer = x.jouer ? 1 : 0; c.in.track = !!x.jouer; } }
    if (x.kind) d.kind = x.kind;
    CTRL.emit('midi');
    return d.key;
  }
  // débrancher un contrôleur virtuel : ses affectations restent (elles reviendront avec lui)
  function removeVirtual(key) {
    const d = devs.get(key);
    if (!d || !d.virtuel) return false;
    devs.delete(key); TRAFIC.delete(key); CTRL.emit('midi'); return true;
  }
  function perform(ev) {
    const sk = ev.pk + ':' + ev.ch;
    if (ev.type === 'note') {
      const k = sk + ':' + ev.num;
      // zone séquences : les 64 notes à partir de la note de départ lancent les séquences 1 à 64 (pas sur le canal batterie GM)
      const Mi = TB.S.midi;
      if (M.zoneLearn && ev.on) { M.zoneLearn = false; Mi.zb = Math.max(0, Math.min(64, ev.num)); Mi.zone = 1; TB.save(); CTRL.emit('state', 'zone'); if (typeof UI !== 'undefined') UI.toast('ZONE SÉQUENCES : ' + PARAMS.note(Mi.zb) + ' → ' + PARAMS.note(Mi.zb + 63)); return; }
      if (Mi.zone && ev.ch !== Mi.drumCh && ev.num >= (Mi.zb | 0) && ev.num < (Mi.zb | 0) + 64) { if (ev.on) CTRL.fire('seqslot:' + (ev.num - (Mi.zb | 0))); return; }
      if (ev.on) {
        const prev = owner.get(k); if (prev) { owner.delete(k); TB.noteOff(prev.i, prev.n); relacherNote(prev); }
        if (!TB.ctx) return;
        const r = route(ev.ch, ev.num, ev.tg), vel = Math.pow(ev.val, TB.S.midi.vcurve || 1);
        if (TB.KIND[r.i] === 'drum') {
          TB.hit(r.i, vel, r.gm ? 0 : ev.num - 60);
          CTRL.record(r.i, r.gm ? null : ev.num, vel);
          if (abonnesNote.size) notifierNote({ on: true, piste: r.i, note: r.gm ? 0 : ev.num - 60, vel, midi: ev.num, canal: ev.ch });
          return;
        }
        const n = r.gm ? ETAT.kit.v[r.i].root : ev.num;
        TB.noteOn(r.i, n, vel);
        owner.set(k, { i: r.i, n, rec: CTRL.record(r.i, r.gm ? null : n, vel), v: vel, midi: ev.num, canal: ev.ch });
        if (abonnesNote.size) notifierNote({ on: true, piste: r.i, note: n, vel, midi: ev.num, canal: ev.ch });
      } else {
        const o = owner.get(k); if (o) { owner.delete(k); TB.noteOff(o.i, o.n); relacherNote(o); if (o.rec) CTRL.recordEnd(o.rec); }
      }
      return;
    }
    const s = state(sk), i = route(ev.ch, -1, ev.tg).i;
    if (ev.type === 'pb') {
      s.pb = ev.raw / 8192 - 1; if (Math.abs(s.pb) < 0.002) s.pb = 0;
      TB.ctl(i, 'pb', s.pb * (TB.S.midi.pbr || 2)); if (s.pb) s.pbT.add(i); else s.pbT.delete(i);
      return;
    }
    if (ev.type !== 'cc') return;
    if (ev.num === 1) { s.mw = ev.val; TB.ctl(i, 'mw', s.mw); if (s.mw) s.mwT.add(i); return; }
    if (ev.num === 64) {
      const on = ev.raw >= 64;
      if (on && !s.sus) { s.susT.add(i); TB.ctl(i, 'sus', 1); }
      else if (!on && s.sus) { for (const t of s.susT) TB.ctl(t, 'sus', 0); s.susT.clear(); }
      s.sus = on ? 1 : 0; return;
    }
    if (ev.num === 120 || ev.num === 123) { releaseSource(sk); TB.allOff(); return; }
  }
  function releaseSource(sk) {
    for (const [k, o] of owner) if (k.startsWith(sk + ':')) { TB.noteOff(o.i, o.n); relacherNote(o); owner.delete(k); }
    const s = src.get(sk); if (s) { for (const t of s.susT) TB.ctl(t, 'sus', 0); s.susT.clear(); s.sus = 0; }
  }
  // [FILTRE PAR APPAREIL] relâche ce que l'appareil tenait (notes, sustain, molettes)
  function relacherAppareil(key) {
    for (const sk of [...src.keys()]) if (sk.startsWith(key + ':')) releaseSource(sk);
    for (const [k, o] of [...owner]) if (k.startsWith(key + ':')) { TB.noteOff(o.i, o.n); relacherNote(o); owner.delete(k); }
  }
  // changement de piste en mode OMNI : les notes tenues restent à leur piste, l'état des contrôles suit la nouvelle piste
  function retarget(old, nw) {
    const pbr = TB.S.midi.pbr || 2;
    for (const s of src.values()) {
      if (s.sus) { TB.ctl(nw, 'sus', 1); s.susT.add(nw); }
      if (s.pb) { for (const t of s.pbT) TB.ctl(t, 'pb', 0); s.pbT.clear(); TB.ctl(nw, 'pb', s.pb * pbr); s.pbT.add(nw); }
      if (s.mw) { for (const t of s.mwT) TB.ctl(t, 'mw', 0); s.mwT.clear(); TB.ctl(nw, 'mw', s.mw); s.mwT.add(nw); }
    }
  }
  function panic() {
    for (const o of owner.values()) { TB.noteOff(o.i, o.n); relacherNote(o); }
    owner.clear();
    for (const s of src.values()) { s.sus = 0; s.susT.clear(); s.pb = 0; s.pbT.clear(); s.mw = 0; s.mwT.clear(); }
    for (let i = 4; i < 8; i++) { TB.ctl(i, 'sus', 0); TB.ctl(i, 'pb', 0); TB.ctl(i, 'mw', 0); }
    if (typeof TB.panicAll === 'function') TB.panicAll(); else TB.allOff();
  }
  // ---------- affectations (MIDI learn) ----------
  const sameSig = (m, ev) => m.type === ev.type && m.num === ev.num && (m.ch === 0 || m.ch === ev.ch) && (m.port === '*' || m.port === ev.pk || norm(m.port) === ev.pk);
  // une affectation apprise sur un SMC ne vaut que pour sa page (m.page) ; sans page, elle vaut partout
  // les affectations apprises passent avant les réglages d'origine (CC 7, 71, 74 valent partout) : sans cela, un CC appris sur autre chose restait muet
  function findMap(ev, page) {
    let fallback = null;
    for (const m of M.maps) if (sameSig(m, ev) && (!m.page || m.page === page)) { if (!m.builtin) return m; if (!fallback) fallback = m; }
    return fallback;
  }
  function concrete(target, ch) {
    if (target.indexOf(':ch') < 0) return target;
    return target.replace(/:ch(?=$|:)/, ':' + route(ch, -1).i);
  }
  function keyOf(id) {
    const r = CTRL.resolve(id); if (!r) return '';
    if (r.kind === 'p') return 'p:' + r.i + ':' + r.key;
    if (r.kind === 'fx') return 'fx:' + r.path;
    if (r.kind === 'g') return r.key;
    return id;
  }
  function apply(m, ev, target) {
    const tgt = concrete(target, ev.ch);
    if (CTRL.isAction(tgt)) {
      // la vélocité du contrôleur suit l'action (pads appris, JOUER…), avec la courbe de vélocité de RÉGLAGES › MIDI
      if (ev.type === 'note') { CTRL.fire(tgt, ev.on, ev.on ? Math.pow(ev.val, TB.S.midi.vcurve || 1) : 0); return; }
      const on = ev.val >= 0.5;
      if (on && !m.st) CTRL.fire(tgt, true, ev.val); else if (!on && m.st) CTRL.fire(tgt, false);
      m.st = on; return;
    }
    const meta = CTRL.meta(tgt); if (!meta) return;
    const lo = m.min == null ? 0 : m.min, hi = m.max == null ? 1 : m.max;
    if (ev.type === 'note') {
      if (m.mode === 'momentary') CTRL.set01(tgt, ev.on ? hi : lo, 'midi');
      else if (ev.on) CTRL.set01(tgt, Math.abs(CTRL.get01(tgt) - hi) < 0.01 ? lo : hi, 'midi');
      return;
    }
    if (m.mode === 'rel1' || m.mode === 'rel2') {
      const r = ev.raw, d = m.mode === 'rel1' ? (r < 64 ? r : -(r - 64)) : (r < 64 ? r : r - 128);
      if (!d) return;
      // [MOLETTES DU SMC · MOTIF / SEQ / CHAÎNE] cible discrète du séquenceur : un cran = un vrai pas
      // (LONGUEUR, RÉSOLUTION, SENS, PROBABILITÉ, RATCHET, DURÉE, ACCENT, POSITION, COPY…).
      const rk = CTRL.resolve(tgt);
      if (rk && rk.kind === 'sq') {
        CTRL.step(tgt, Math.sign(d));
        return;
      }
      const a = Math.min(lo, hi), b = Math.max(lo, hi), steps = meta.type === 'enum' || meta.type === 'int' ? PARAMS.count(meta) : 0;
      if (steps && steps <= 32) {
        m.acc = (m.acc || 0) + d; const need = 3;
        if (Math.abs(m.acc) < need) return;
        const dir = Math.sign(m.acc); m.acc = 0;
        CTRL.set01(tgt, clamp(CTRL.get01(tgt) + dir / (steps - 1), a, b), 'midi'); return;
      }
      // [VITESSE] les molettes du SMC (et tout codeur relatif) font 1/64 de course par cran, avec accélération
      // quand on tourne vite : 200 crans pour la course entière était beaucoup trop lent au doigt.
      const nowT = performance.now(), dtT = nowT - (m.t || 0); m.t = nowT;
      const boost = dtT < 24 ? 2.6 : dtT < 55 ? 1.8 : dtT < 110 ? 1.35 : 1;
      const fine = (typeof ST !== 'undefined' && ST.shift) ? .35 : 1;
      const speed = (Math.abs(d) > 1 ? Math.abs(d) * 1.6 : 1) * boost * fine;
      CTRL.set01(tgt, clamp(CTRL.get01(tgt) + Math.sign(d) * speed * (b - a) / 64, a, b), 'midi'); return;
    }
    const x = lo + ev.val * (hi - lo);
    if (m.pickup && !caught(m, tgt, x)) return;
    CTRL.set01(tgt, x, 'midi');
  }
  // reprise douce : la valeur ne bouge qu'une fois que le contrôle physique a rejoint (ou croisé) la valeur actuelle
  function caught(m, tgt, x) {
    const k = keyOf(tgt);
    if (m.ck !== k) { m.ck = k; m.caught = false; m.prev = null; }
    if (!m.caught) {
      const cur = CTRL.get01(tgt);
      if (Math.abs(x - cur) < 0.04 || (m.prev != null && (m.prev - cur) * (x - cur) <= 0)) m.caught = true;
      m.prev = x; m.ghost = x;
      if (!m.caught) { CTRL.emit('ghost', tgt); return false; }
    }
    m.prev = x; return true;
  }
  function uncatch(r) {
    const k = r.kind === 'p' ? 'p:' + r.i + ':' + r.key : r.kind === 'fx' ? 'fx:' + r.path : r.kind === 'sq' ? '@sq:' + r.n : r.key;
    for (const m of M.maps) if (m.ck === k) m.caught = false;
    for (const m of SMC.fader) if (m.ck === k) m.caught = false;
    for (const m of SMC.vpot) if (m.ck === k) m.caught = false;
  }
  // [MATRICE · CONTEXTE] changement de mode de la matrice, de page ou de piste : le sens des molettes change,
  // mais leur POSITION physique reste. Une capture « douce » acquise dans l'ancien contexte serait fausse
  // (une molette paraîtrait déjà attrapée alors qu'elle règle autre chose) : on réclame une nouvelle capture.
  let encCtx = '';
  function encContext() { return (ST.edGrid | 0) + '|' + (ST.page | 0) + '|' + (ST.seqPots ? 1 : 0) + '|' + ST.sel; }
  function syncEncContext() {
    const c = encContext();
    if (c === encCtx) return;
    encCtx = c;
    for (const m of SMC.vpot) { m.caught = false; m.acc = 0; }
    for (const m of M.maps) if (m.type === 'cc') { m.caught = false; m.acc = 0; }
  }
  function ghost(id) {
    const k = keyOf(id);
    for (const m of SMC.fader) if (m.ck === k && !m.caught && m.prev != null) return m.prev;
    for (const m of M.maps) if (m.ck === k && !m.caught && m.prev != null) return m.prev;
    return null;
  }
  function learnStart(target) {
    if (typeof LEARNLOCK !== 'undefined' && LEARNLOCK.blocked(target)) { try { UI.toast('LEARN BLOQUÉ POUR CE PARAMÈTRE'); } catch (e) { if (globalThis.journal && globalThis.journal.avertir) globalThis.journal.avertir('midi', e); } return; }
    M.tail = null; M.learn = { target, t0: performance.now() };
    if (!M.ok) enable();
    CTRL.emit('learn');
  }
  function learnCancel() { M.learn = null; CTRL.emit('learn'); }
  function capture(ev) {
    if (ev.type === 'note' && !ev.on) return false;
    if (ev.type === 'cc' && ev.num >= 120) return false;
    if (ev.type === 'pb' && Math.abs(ev.raw - 8192) < 300 && !ev.smc) return false; // un pitch bend au repos n'est pas un geste
    const target = M.learn.target;
    const act = CTRL.isAction(target);
    const pg = ev.page || null;
    let m = M.maps.find((x) => (x.port === ev.pk || norm(x.port) === ev.pk) && x.type === ev.type && x.ch === ev.ch && x.num === ev.num && (x.page || null) === pg);
    if (!m) { m = { port: ev.pk, type: ev.type, ch: ev.ch, num: ev.num }; if (pg) m.page = pg; M.maps.push(m); }
    Object.assign(m, { target, min: 0, max: 1, mode: ev.type === 'note' ? (act || /^trig/.test(target) ? 'momentary' : 'toggle') : 'abs', pickup: ev.type !== 'note' && !act, caught: false, ck: null, prev: null, st: false, builtin: false });
    // reprise douce seulement pour les faders du SMC (position physique connue) ; un potard appris répond tout de suite
    if (!ev.smc || ev.type === 'note') m.pickup = false;
    M.learn = null;
    // molettes du SMC (CC 16–23) : toujours relatives
    if (ev.smc && ev.type === 'cc' && ev.num >= 16 && ev.num <= 23) { m.mode = 'rel1'; m.pickup = false; }
    // encodeur qui se déclare relatif (PAD K16-N3) : mode posé tout de suite, pas de devinette après 700 ms
    else if (ev.rel) { m.mode = ev.rel === 2 ? 'rel2' : 'rel1'; m.pickup = false; }
    else if (ev.type === 'cc') { M.tail = { map: m, vals: [ev.raw], until: performance.now() + 700 }; setTimeout(() => finishLearn(m), 720); }
    CTRL.emit('learn', target); CTRL.saveSoon();
    return true;
  }
  // un codeur sans fin envoie toujours les mêmes petites valeurs (1, 65, 127…) : il passe en mode relatif
  function finishLearn(m) {
    const t = M.tail; if (!t || t.map !== m) return; M.tail = null;
    if (m.type !== 'cc') return;
    const v = t.vals, uniq = [...new Set(v)];
    const relLike = v.length >= 3 && uniq.length <= 3 && uniq.every((x) => (x >= 1 && x <= 7) || (x >= 57 && x <= 71) || x >= 121);
    if (relLike) { m.mode = uniq.some((x) => x >= 121) ? 'rel2' : 'rel1'; m.pickup = false; }
    CTRL.emit('learn', m.target); CTRL.saveSoon();
  }
  function forget(target) {
    const k = keyOf(target), before = M.maps.length;
    M.maps = M.maps.filter((m) => !(m.target === target || (!/:sel|slot|:ch/.test(m.target) && keyOf(m.target) === k)));
    if (M.maps.length !== before) { CTRL.emit('learn'); CTRL.saveSoon(); }
  }
  function mapsFor(target) { const k = keyOf(target); return M.maps.filter((m) => m.target === target || (!/:sel|slot|:ch/.test(m.target) && keyOf(m.target) === k)); }
  function sigText(m) {
    const t = m.type === 'cc' ? 'CC ' + m.num : m.type === 'note' ? 'NOTE ' + m.num : 'PITCH BEND';
    const dv = devs.get(m.port) || devs.get(norm(m.port));
    return t + ' · ' + (m.ch ? 'CANAL ' + m.ch : 'TOUS CANAUX') + ' · ' + (m.port === '*' ? 'TOUS APPAREILS' : dv ? dv.name : clean(m.port)) + (m.page && typeof PAGES !== 'undefined' ? ' · PAGE ' + PAGES.name(m.page) : '');
  }
  function defaults() {
    return [
      { port: '*', type: 'cc', ch: 0, num: 7, target: 'lvl:ch', min: 0, max: 1, mode: 'abs', pickup: false, builtin: true },
      { port: '*', type: 'cc', ch: 0, num: 74, target: 'cut:ch', min: 0, max: 1, mode: 'abs', pickup: false, builtin: true },
      { port: '*', type: 'cc', ch: 0, num: 71, target: 'res:ch', min: 0, max: 1, mode: 'abs', pickup: false, builtin: true }];
  }
  M.maps = defaults();
  const exportMaps = () => M.maps.map((m) => Object.assign({ port: m.port, type: m.type, ch: m.ch, num: m.num, target: m.target, min: m.min, max: m.max, mode: m.mode, pickup: !!m.pickup, builtin: !!m.builtin }, m.page ? { page: m.page } : {}));
  function importMaps(a) { if (!Array.isArray(a)) return; M.maps = a.filter((m) => m && m.type && m.target).map((m) => Object.assign({}, m)); CTRL.emit('learn'); }
  // ---------- appareils : réglages par appareil (RÉGLAGES → MIDI) ----------
  // ST.ctrls[appareil] = { on, type: 'auto'|'smc'|'clavier', role: 'auto'|'principal'|'second', page2: page du second SMC, target: −1 (piste choisie) | 0..7, nav: { nom: note } }
  // Boutons du bas du SMC (mode DAW) : ⏵ 94 · ⏸ 93 · ⏺ 95 · ⏪ 91 = MODE · ⏩ 92 · « 46 (ou 48) · » 47 (ou 49) · ▲ 96 · ▼ 97 · ◀ 98 · ▶ 99.
  // SHIFT et BT n'envoient rien en MIDI ; « », ▲ ▼ ◀ ▶ s'allument seuls quand on les tient (leur voyant ne se commande pas).
  const NAVDEF = { play: 94, pause: 93, rec: 95, mode: 91, ff: 92, bl: 46, br: 47, up: 96, dn: 97, le: 98, ri: 99 };
  const NAVALT = { 48: 'bl', 49: 'br' };
  const NAVNAMES = ['play', 'pause', 'rec', 'mode', 'ff', 'bl', 'br', 'up', 'dn', 'le', 'ri'];
  const NAVLBL = { play: 'LECTURE ⏵', pause: 'PAUSE ⏸', rec: 'ENREGISTREMENT ⏺', mode: 'MODE (⏪)', ff: 'AVANCE ⏩', bl: '«', br: '»', up: '▲', dn: '▼', le: '◀', ri: '▶' };
  const devs = new Map();   // appareil → { key, name, ins, outs, smc, press, leds, own, fpos, fT, fsT, fsV, fsent, ledT, meterT }
  const kOf = (a) => (typeof a === 'string' ? a : a.phys || a.key);
  // [TRACK / SYNC / REMOTE] permissions par appareil, en entrée et en sortie.
  // cfg() complète toujours les deux objets pour que les anciens réglages (on/dir) et les bancs d'essai restent lisibles.
  function cfg(key) {
    const C = ST.ctrls || (ST.ctrls = {});
    let c = C[key];
    if (!c) c = C[key] = { type: 'auto', role: 'auto', page2: 'mix', target: -1, classic: 0 };
    if (!c.in || typeof c.in !== 'object') c.in = { track: true, sync: false, remote: true };
    if (!c.out || typeof c.out !== 'object') c.out = { track: true, sync: false, remote: true, clockDelayMs: 0 };
    if (!Number.isFinite(+c.out.clockDelayMs)) c.out.clockDelayMs = 0;
    return c;
  }
  const pOutDe = (a) => cfg(kOf(a)).out;
  // Compatibilité des anciens réglages globaux d'appareil : « actif » = au moins une case, « dir » = entrées/sorties disponibles.
  const cOn = (a) => { const c = cfg(kOf(a)); return !!(c.in.track || c.in.sync || c.in.remote || c.out.track || c.out.sync || c.out.remote); };
  const cDir = (a) => {
    const c = cfg(kOf(a));
    const entree = !!(c.in.track || c.in.sync || c.in.remote);
    const sortie = !!(c.out.track || c.out.sync || c.out.remote);
    return entree && sortie ? 'both' : entree ? 'in' : sortie ? 'out' : 'off';
  };
  const cIn = (a) => { const p = cfg(kOf(a)).in; return !!(p.track || p.sync || p.remote); };
  const cOut = (a) => { const p = cfg(kOf(a)).out; return !!(p.track || p.sync || p.remote); };
  function isSmcDev(a) { const k = kOf(a), c = cfg(k), d = devs.get(k); return c.type === 'smc' || (c.type === 'auto' && isSmcName(d ? d.name : a.label || a.name || k)); }
  function roleOf(a) {
    // tout SMC suit la page choisie à l'écran (MIXEUR, ÉDITION…) ; un SMC n'a sa propre page que s'il est réglé à la main en « second »
    // (avant : le 2e port nommé « SMC » — USB + Bluetooth, ou 2 ports sur iPad — devenait « second », bloqué sur PAS À PAS)
    const c = cfg(kOf(a)); return c.role === 'second' ? 'second' : 'principal';
  }
  // [SMC MODE CLAVIER] option ponctuelle : le SMC principal joue la page CLAVIER sans changer l'écran
  // (SHIFT + onglet CLAVIER dans la barre des pages). La combinaison refaite, ou le choix d'une page
  // sur le SMC lui-même (⏪ ■, « »), rend au SMC le suivi de la page affichée.
  let smcClav = false;
  function smcClavSet(on, msg) {
    on = !!on; if (on === smcClav) return smcClav;
    if (smcClav && !on && typeof PAGES !== 'undefined' && PAGES.stopClavKeys) PAGES.stopClavKeys();   // pas de note coincée
    smcClav = on;
    for (const d of devs.values()) if (d.smc) d.leds.clear();   // les voyants suivent la nouvelle page
    if (msg && typeof UI !== 'undefined' && UI.toast) UI.toast(msg);
    CTRL.emit('state', 'page');
    return smcClav;
  }
  function toggleSmcClav() {
    return smcClavSet(!smcClav, !smcClav
      ? 'SMC · MODE CLAVIER · BOUTONS = NOTES DE LA PISTE CHOISIE · SHIFT+CLAVIER POUR EN SORTIR'
      : 'SMC · SUIT DE NOUVEAU LA PAGE AFFICHÉE');
  }
  function clearSmcClav() { return smcClavSet(false); }
  // page d'un SMC : le principal suit la page commune (écran), ou la page CLAVIER en mode clavier ;
  // un second SMC garde la sienne (choisie avec son propre ⏪)
  function pageOf(a) { const k = kOf(a); if (roleOf(k) === 'principal') return smcClav ? 'clav' : PAGES.cur(); const p = cfg(k).page2; return PAGES.D[p] ? p : 'mix'; }
  const pickFor = (d) => (roleOf(d.key) === 'principal' ? (id) => { clearSmcClav(); PAGES.go(id); }
    : (id) => { cfg(d.key).page2 = id; CTRL.saveSoon(); d.leds.clear(); if (typeof UI !== 'undefined') UI.toast('SMC 2 · ■' + (PAGES.LIST.indexOf(id) + 1) + ' ' + PAGES.name(id)); CTRL.emit('state', 'page'); });
  function navOf(d) { const c = cfg(d.key).nav || {}, o = Object.assign({}, NAVDEF, c); if (c.rew != null && c.mode == null) o.mode = c.rew; delete o.rew; delete o.shift; return o; }
  function navName(nav, n) { for (const k of NAVNAMES) if (nav[k] === n) return k; return NAVALT[n] && !Object.values(nav).includes(n) ? NAVALT[n] : null; }
  const A8 = () => new Array(8);
  function dev(x) {
    const k = kOf(x); let d = devs.get(k);
    if (!d) {
      d = { key: k, name: x.label || clean(x.name || k), kind: x.kind || '', ins: [], outs: [], smc: false, press: new Map(), leds: new Map(), own: new Map(), ledT: 0, meterT: 0,
        fpos: A8().fill(null), fT: A8().fill(-1e9), fsT: A8().fill(-1e9), fsV: A8().fill(-1), fsent: A8().fill(false) };
      devs.set(k, d);
    }
    if (x.label && !/^MIDI(IN|OUT)/i.test(x.name || '')) d.name = x.label;
    if (x.kind) d.kind = x.kind;
    return d;
  }
  const nomDe = (d) => { const n = String(cfg(d.key).nom || '').trim(); return n || d.name; };
  function devList() {
    return [...devs.values()].map((d) => {
      const smc = isSmcDev(d.key), t = trafic(d.key), c = cfg(d.key);
      return { key: d.key, name: nomDe(d), port: d.name, virtuel: !!d.virtuel, kind: d.kind || '', smc, role: smc ? roleOf(d.key) : null, page: smc ? pageOf(d.key) : null,
        ins: d.ins.length, outs: d.outs.length, on: cOn(d.key) ? 1 : 0, dir: cDir(d.key),
        in: Object.assign({}, c.in), out: Object.assign({}, c.out), classic: !!c.classic, type: c.type || 'auto', jouer: !!c.jouer,
        rxDernier: t.rx, txDernier: t.tx, rxN: t.rxN, txN: t.txN };
    });
  }
  // ---------- SMC-Mixer (protocole Mackie Control, mode DAW du boîtier) ----------
  // Table vérifiée sur deux relevés faits avec le boîtier (MIDI learn « M-Wave SMC-Mixer Broadcast Mapping » et
  // le mapping officiel de Mixxx 2.5.1, MVave-SMC-Mixer) :
  //   faders        : pitch bend canaux 1–8 (E0–E7), 0 → 16256 (l'octet bas vaut toujours 0)
  //   molettes      : CC 16–23 (0x10–0x17), relatives : 1 = un cran à droite, 65 (0x41) = un cran à gauche, sans accélération
  //   boutons       : R 0–7 · S 8–15 · M 16–23 · ■ 24–31 (note-on 127 à l'appui, note-off 0x80 au relâché)
  //   bas           : ⏪ 91 · ⏩ 92 · ⏸ 93 · ⏵ 94 · ⏺ 95 · « 46 · » 47 · ▲ 96 · ▼ 97 · ◀ 98 · ▶ 99
  //   voyants       : note-on 127 / note-on 0 (le SMC ignore les note-off) ; « » ◀ ▶ ▲ ▼ s'allument seuls
  //   voyant de tranche (au-dessus du fader) : il CLIGNOTE tant que la valeur renvoyée par le logiciel (pitch bend)
  //                   n'est pas la position du fader ; le micrologiciel ne sait pas encore l'allumer fixe.
  //   le SMC n'a ni couronnes de LED autour des molettes ni vu-mètres : on ne leur envoie rien.
  // Tolérés au cas où (autres boîtiers Mackie) : V-pot poussé 32–39 · capteurs des faders 104–112 · molette CC 60 → tempo
  function smc(d, ev, page) {
    const nav = navOf(d);
    if (ev.type === 'pb') {
      const n = ev.ch - 1; if (n < 0 || n > 7) return false;
      const t = performance.now();
      if (t - d.fsT[n] < 80 && ev.raw === d.fsV[n]) return true;   // écho de ce qu'on vient d'envoyer au voyant du fader : ignoré
      d.fpos[n] = ev.raw; d.fT[n] = t;
      apply(SMC.fader[n], ev, PAGES.faderId(page, n)); return true;
    }
    if (ev.type === 'cc') {
      if (ev.num >= 16 && ev.num <= 23) {
        // [MOLETTES DU SMC ⇄ PETITS ÉCRANS] les 8 molettes suivent TOUJOURS la page affichée à l'écran
        // (celle dont les 8 petits écrans affichent la cible et la valeur), même quand le SMC est en
        // « mode clavier » ou réglé en « second » avec sa propre page : sinon ses molettes réglaient
        // un autre réglage que celui montré par les écrans. PAGES.vpot et PAGES.vpotInfo partagent la
        // même règle (page courante, ou séquenceur si le mode MOTIF / SEQ / CHAÎNE prend les molettes),
        // donc les molettes restent systématiquement aux paramètres affichés.
        const n = ev.num - 16, s = ev.raw < 64 ? ev.raw : -(ev.raw - 64), id = PAGES.vpot(PAGES.cur(), n, s);
        if (id) apply(SMC.vpot[n], ev, id);
        return true;
      }
      if (ev.num === 60) { const dl = ev.raw < 64 ? ev.raw : -(ev.raw - 64); CTRL.setValue('bpm', Math.round(TB.S.bpm + dl)); return true; }
      return false;
    }
    if (ev.type !== 'note') return false;
    const n = ev.num;
    if (n >= 104 && n <= 112) return true; // capteurs tactiles des faders
    // certains SMC allument eux-mêmes le voyant d'un bouton à l'appui (ou au relâché) : on réimpose l'état réel juste après
    reassert(d, n);
    const nm = navName(nav, n);
    if (nm) {
      if (nm === 'play' || nm === 'pause' || nm === 'rec') {
        if (PAGES.customNav && PAGES.customNav(page, nm, ev.on)) return true;
        if (nm === 'play') { if (ev.on) CTRL.fire('playstop'); }
        else if (nm === 'pause') CTRL.fire('recv', !!ev.on);
        else if (ev.on) CTRL.fire('rec');
      }
      // [SHIFT] le bouton SHIFT du boîtier n'envoie rien en MIDI : la flèche ▶ du SMC (note 99, « ri »)
      // est affectée au SHIFT de TAMBOUR (même action que la touche SHIFT de la barre) et perd sa navigation.
      // [SHIFT MOMENTANÉ] comme la touche écran : allumé PENDANT L'APPUI uniquement, éteint au relâchement.
      else if (nm === 'ri') { CTRL.fire('shift', !!ev.on); }
      else PAGES.nav(page, nm, ev.on, d.key, pickFor(d));
      return true;
    }
    if (n <= 31) { PAGES.button(page, n, ev.on, d.key); return true; }
    // le V-pot poussé remet par défaut le réglage affiché par le petit écran de même rang (même page que la molette)
    if (n <= 39) { PAGES.push(PAGES.cur(), n - 32, ev.on); return true; }
    return false;
  }
  // ---------- voyants ----------
  // Boutons : note-on vers TOUTES les sorties de l'appareil (127 = allumé, 0 = éteint ; le SMC ignore les note-off).
  // Appelé à chaque image : seul ce qui a changé est envoyé ; les boutons sont tous renvoyés toutes les 3 s (SMC rebranché…).
  const send = (d, msg) => { if (!cfg(d.key).out.remote) return; let ok = false; for (const o of d.outs) { if (!pOutDe(o.phys).remote) continue; try { o.port.send(msg); ok = true; } catch (e) { /* sortie fermée */ } } if (ok) noterTrafic(d.key, 'tx'); };
  // ---------- horloge de sortie MIDI : SYNC OUT par port ----------
  // 24 impulsions par noire (F8), FA au départ (ou F2 + FB si déjà en lecture), FC à l'arrêt. L'horloge tourne
  // aussi à l'arrêt (esclaves prêts, tempo connu). Elle ne va qu'aux ports dont cfg(phys).out.sync est coché,
  // jamais au SMC-Mixer, et jamais à la source EXT (même phys) pour ne pas la renvoyer en boucle.
  // Chaque port a son propre état et son délai out.clockDelayMs (positif = plus tard).
  const CKP = new Map();   // phys → { on, n, stopN, stopT, stopBpm }
  function sortiesHorloge() {
    if (!M.acc || M.off) return [];
    const src = extArme() ? sourceExt() : '';
    return M.outs.filter((o) => !isSmcDev(o.phys) && o.phys !== src && pOutDe(o.phys).sync === true);
  }
  const delayMsDe = (phys) => {
    const d = +pOutDe(phys).clockDelayMs;
    return Number.isFinite(d) ? Math.max(-500, Math.min(500, d)) : 0;
  };
  function envoyerHorloge(o, msg, ts) {
    try { if (ts != null) o.port.send(msg, ts); else o.port.send(msg); noterTrafic(o.phys, 'tx'); }
    catch (e) { try { o.port.send(msg); noterTrafic(o.phys, 'tx'); } catch (e2) { /* sortie fermée */ } }
  }
  function arreterPortHorloge(phys, fc) {
    const st = CKP.get(phys); if (!st) return;
    if (fc && st.on && M.acc && !M.off) {
      const o = M.outs.find((x) => x.phys === phys);
      if (o) { try { o.port.send([0xFC]); noterTrafic(phys, 'tx'); } catch (e) { /* sortie fermée */ } }
    }
    CKP.delete(phys);
  }
  // Réconcilie les ports cibles : un port qui perd SYNC reçoit FC (s'il jouait) et son état est oublié.
  function majCiblesHorloge() {
    const cibles = sortiesHorloge();
    const gardees = new Set(cibles.map((o) => o.phys));
    for (const phys of [...CKP.keys()]) if (!gardees.has(phys)) arreterPortHorloge(phys, true);
    for (const o of cibles) if (!CKP.has(o.phys)) CKP.set(o.phys, { on: false, n: -1, stopN: null, stopT: 0, stopBpm: 0 });
  }
  function clockOut() {
    const outs = sortiesHorloge();
    majCiblesHorloge();
    if (!outs.length) return;
    const ctx = TB.ctx; if (!ctx) return;
    // [LINK] En session Ableton Link (LinkKit) partagée, les ticks sont DÉRIVÉS de la
    // référence Link : beat et tempo relus dans l'état natif (calculé à l'heure de rendu
    // audio), une impulsion tous les 1/24 de temps, datée dans la base performance.now puis
    // confiée à Web MIDI ou au pont natif (CoreMIDI horodaté). On ne fait pas avancer une
    // seconde horloge : la position part de Link à chaque passage.
    let refL = null;
    try {
      if (typeof ST !== 'undefined' && ST.sync && ST.sync.link && typeof LINK !== 'undefined') {
        const sl = LINK.state;
        if (sl && sl.enabled && sl.beat != null && !sl.local) refL = sl;
      }
    } catch (e) { /* rien */ }
    const now = refL ? performance.now() / 1000 : ctx.currentTime;
    let base = refL ? 0 : performance.now() - now * 1000;   // base Web MIDI = performance.now()
    let b = TB.transport.beat(), play = !!TB.playing && b != null;
    let bpm = Math.max(20, Math.min(420, +TB.S.bpm || 120));
    if (refL) {
      bpm = Math.max(20, Math.min(420, +refL.tempo || bpm));
      // Le beat Link est daté de la lecture native : on l'extrapole au présent (tempo
      // constant sur quelques dizaines de ms), puis on en déduit les ticks suivants.
      let age = 0;
      try { if (refL.recuMs) age = Math.max(0, Math.min(250, performance.now() - refL.recuMs)) / 1000; } catch (e) { age = 0; }
      b = +refL.beat + age * bpm / 60;
      play = !!TB.playing && Number.isFinite(b);
    }
    const spb = 60 / bpm;
    if (!refL) {
      // base Web MIDI = performance.now() ; getOutputTimestamp = correspondance exacte
      try { const ot = ctx.getOutputTimestamp && ctx.getOutputTimestamp(); if (ot && ot.performanceTime > 0 && ot.contextTime > 0) { const o = ot.performanceTime - ot.contextTime * 1000; if (Math.abs(o - base) < 250) base = o; } } catch (e) { /* repli */ }
    }
    for (const o of outs) {
      let st = CKP.get(o.phys);
      if (!st) { st = { on: false, n: -1, stopN: null, stopT: 0, stopBpm: 0 }; CKP.set(o.phys, st); }
      const delay = delayMsDe(o.phys);
      const leadMs = 20 + Math.max(0, -delay);
      const env = (msg, ts) => envoyerHorloge(o, msg, ts);
      if (play && !st.on) {   // départ : FA, ou position (double-croches) + reprise FB si la lecture est déjà en cours
        st.on = true; st.n = b > 0 ? Math.floor(b * 24) : -1;
        if (b > 0.25) { const pos = Math.max(0, Math.min(16383, Math.floor(b * 4))); env([0xF2, pos & 0x7F, (pos >> 7) & 0x7F]); env([0xFB]); } else env([0xFA]);
      } else if (!play && st.on) { st.on = false; env([0xFC]); st.stopN = st.n; st.stopBpm = 0; }
      if (play) {   // impulsion n à t = now + (n/24 − position) × durée d'un temps ; on n'envoie que [maintenant, +avance]
        const want = Math.floor(b * 24 + 1e-6);
        if (Math.abs(want - st.n) > 48) st.n = want;   // onglet en arrière-plan : pas de rafale de rattrapage
        let n = st.n + 1, guard = 0;
        while (guard++ < 64) { const t = now + (n / 24 - b) * spb; if ((t - now) * 1000 > leadMs) break; env([0xF8], base + t * 1000 + delay); st.n = n; n++; }
        continue;
      }
      if (st.stopN == null) st.stopN = st.n;   // à l'arrêt : F8 continue au tempo courant
      if (st.stopBpm !== bpm) { st.stopBpm = bpm; st.stopT = now; }
      let guard = 0;
      while (guard++ < 64) { const nextN = st.stopN + 1, t = st.stopT + (nextN - st.stopN) * (spb / 24); if ((t - now) * 1000 > leadMs) break; env([0xF8], base + t * 1000 + delay); st.stopN = nextN; }
    }
  }
  // [TIMERS] minuteur seulement si au moins une sortie non-SMC a SYNC coché.
  function clockOutStop(envoyerFC) {
    if (clockTimer) { clearTimeout(clockTimer); clockTimer = 0; }
    for (const phys of [...CKP.keys()]) arreterPortHorloge(phys, envoyerFC === true);
  }
  function clockOutTick() {
    clockTimer = 0;
    if (!M.acc || M.off) { clockOutStop(false); return; }
    majCiblesHorloge();
    if (!CKP.size) return;
    clockOut(); if (!clockTimer) clockTimer = setTimeout(clockOutTick, 8);
  }
  function clockOutRefresh(envoyerFC) {
    if (envoyerFC === true) clockOutStop(true);
    majCiblesHorloge();
    if (!CKP.size) { if (clockTimer) { clearTimeout(clockTimer); clockTimer = 0; } return; }
    clockOutTick();
  }
  // ---------- envoi d'un message (pads MIDI du sampler…) : dev = clé d'une sortie, ou '' = toutes les sorties sauf le SMC ----------
  // ts : heure performance.now() de l'envoi (le séquenceur programme à l'avance) ; rend le nombre de sorties qui ont reçu le message
  function envoyer(dev, msg, ts) {
    if (!M.acc || M.off) return 0; let n = 0;
    for (const o of M.outs) { if (dev ? o.key !== dev : isSmcDev(o.phys)) continue; if (!pOutDe(o.phys).track) continue; try { if (ts != null) o.port.send(msg, ts); else o.port.send(msg); n++; noterTrafic(o.phys, 'tx'); } catch (e) { /* sortie fermée */ } }
    return n;
  }
  const LIT = 130;   // durée (ms) du voyant de piste après une note
  function ledWant(d) {
    const W = new Map(), page = pageOf(d), nav = navOf(d), now = performance.now(), L = PAGES.leds(page, d.key);
    const carre = ST.ledMode === 'carre' && !PAGES.modeOn(d.key) && (page === 'mix' || page === 'edit' || page === 'morph');   // pages où ■ = la piste
    for (let n = 0; n < 32; n++) W.set(n, carre && n >= 24 && now - ST.flash[n - 24] < LIT ? !L[n] : L[n]);
    for (let n = 32; n < 40; n++) W.set(n, false);
    // [MAPPING SMC] un bouton du bas réaffecté montre l'état de sa cible ; sinon l'état d'origine.
    W.set(nav.play, PAGES.navLed(page, 'play', d.key)); W.set(nav.pause, PAGES.navLed(page, 'pause', d.key)); W.set(nav.rec, PAGES.navLed(page, 'rec', d.key));
    W.set(nav.mode, PAGES.navLed(page, 'mode', d.key)); W.set(nav.ff, PAGES.navLed(page, 'ff', d.key));
    return W;
  }
  // Voyant de chaque tranche (au-dessus du fader). Le SMC le fait clignoter tant que la dernière valeur reçue (pitch bend)
  // n'est pas la position de son fader. TAMBOUR·5 renvoie donc la position exacte du fader dès qu'il bouge (voyant éteint,
  // comme le ferait un logiciel de MAO), et pour faire clignoter le voyant à chaque note de la piste il envoie un court
  // instant une valeur à l'opposé, puis de nouveau la position exacte.
  //   'notes'   : un éclat à chaque note de la piste (il faut que la position du fader soit connue : il a bougé au moins une fois)
  //   'reprise' : on renvoie la valeur réglée : le voyant clignote tant que le fader ne l'a pas rejointe (reprise douce)
  //   'carre'   : c'est le voyant du carré ■ de la piste qui s'allume à chaque note ; 'eteint' : rien
  // Une position inconnue n'est jamais devinée : envoyer une valeur au hasard ferait clignoter le voyant sans fin.
  const FTOP = 16256;
  const holdOf = () => { const v = +ST.ledHold; return v >= 40 && v <= 600 ? v : 150; };
  function sendFader(d, n, raw, now) { d.fsV[n] = raw; d.fsT[n] = now; d.fsent[n] = true; d.leds.set('f' + n, raw); send(d, [0xE0 | n, raw & 127, raw >> 7]); }
  function faderWant(d, page, n, now, mode) {
    const pos = d.fpos[n];
    if (mode === 'reprise') {
      if (now - d.fT[n] < 300) return null;   // fader en mouvement : on ne le contrarie pas
      const fid = PAGES.faderId(page, n);
      if (!fid) return null;                  // fader neutralisé par un mapping perso (« AUCUN »)
      return Math.round(CTRL.get01(fid) * 127) << 7;
    }
    if (pos == null) return null;
    if (mode === 'notes' && now - d.fT[n] > 120 && now - ST.flash[n] < holdOf()) return pos >= 8128 ? 0 : FTOP;   // éclat de note
    return pos;
  }
  function faderSync(d, page, now) {
    const mode = ST.ledMode || 'notes';
    for (let n = 0; n < 8; n++) {
      const v = faderWant(d, page, n, now, mode);
      // [VOYANT DE PISTE] le boîtier ne peut faire clignoter le voyant d'un fader qu'en lui renvoyant une valeur
      // opposée PUIS sa position exacte. Sans position connue (fader jamais bougé depuis le branchement), il n'y a
      // rien à renvoyer : on le dit une fois, au moment où une note aurait dû faire clignoter le voyant.
      if (v == null && !d.hint && mode === 'notes' && now - ST.flash[n] < 200) {
        d.hint = 1;
        if (typeof UI !== 'undefined' && UI.toast) UI.toast('SMC · BOUGEZ CHAQUE FADER UNE FOIS : SON VOYANT POURRA ALORS CLIGNOTER À CHAQUE NOTE');
      }
      if (v == null || d.leds.get('f' + n) === v) continue;
      if (now - d.fT[n] < 300 && now - d.fsT[n] < 30) continue;   // pendant un geste : un écho toutes les 30 ms suffit
      sendFader(d, n, v, now);
    }
  }
  let ledPlanifie = false;
  function syncLedsSoon() {
    if (ledPlanifie) return;
    ledPlanifie = true;
    const faire = () => { ledPlanifie = false; syncLeds(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(faire);
    else setTimeout(faire, 0);
  }
  function syncLeds() {
    if (!M.acc || M.off) return;
    const now = performance.now();
    syncEncContext();   // [MATRICE] capture des molettes réinitialisée dès que l'écran change de mode/page/piste (pas seulement au premier geste MIDI)
    for (const d of devs.values()) {
      if (!d.smc || !cfg(d.key).out.remote || !d.outs.length) continue;
      if (!ST.smcProfile) { if (d.leds.size) ledsOffDev(d); continue; }
      if (now - d.ledT > 3000) { d.ledT = now; for (const k of [...d.leds.keys()]) if (typeof k === 'number') d.leds.delete(k); }
      for (const [note, on] of ledWant(d)) { if (note == null) continue; const v = on ? 127 : 0; if (d.leds.get(note) === v) continue; d.leds.set(note, v); send(d, [0x90, note, v]); }
      faderSync(d, pageOf(d), now);
    }
  }
  function reassert(d, n) {
    setTimeout(() => {
      if (!d.outs.length || !ST.smcProfile) return;
      const w = ledWant(d); if (!w.has(n)) return;
      const v = w.get(n) ? 127 : 0; d.leds.set(n, v); send(d, [0x90, n, v]);
    }, 25);
  }
  function ledsOffDev(d) {
    const now = performance.now();
    for (let n = 0; n < 32; n++) send(d, [0x90, n, 0]);
    for (const n of [91, 92, 93, 94, 95]) send(d, [0x90, n, 0]);
    for (let n = 0; n < 8; n++) if (d.fpos[n] != null && d.fsent[n]) sendFader(d, n, d.fpos[n], now);   // le voyant s'arrête de clignoter
    d.leds.clear();
  }
  function ledsOff() { for (const d of devs.values()) if (d.smc) ledsOffDev(d); }
  // essai du voyant de tranche : une chenille 1 → 8 (deux tours) ; renvoie les faders dont la position n'est pas encore connue
  function unknownFaders() {
    const u = new Set();
    for (const d of devs.values()) if (d.smc && d.outs.length && cfg(d.key).out.remote) for (let n = 0; n < 8; n++) if (d.fpos[n] == null) u.add(n + 1);
    return [...u].sort((a, b) => a - b);
  }
  function testMeter() {
    for (let k = 0; k < 16; k++) setTimeout(() => { ST.flash[k % 8] = performance.now(); }, k * Math.max(220, holdOf() + 80));
    return unknownFaders();
  }
  // apprentissage des boutons du bas : on appuie sur chaque bouton dans l'ordre proposé
  function navLearnStart(key) { M.navLearn = { key, k: 0 }; CTRL.emit('learn'); }
  function navLearnSkip() { const L = M.navLearn; if (!L) return; L.k++; if (L.k >= NAVNAMES.length) M.navLearn = null; CTRL.emit('learn'); }
  function navLearnCapture(pk, ev) {
    const L = M.navLearn; if (!L || L.key !== pk || ev.type !== 'note' || !ev.on) return false;
    if (ev.num <= 39 || (ev.num >= 104 && ev.num <= 112)) { if (typeof UI !== 'undefined') UI.toast('CE BOUTON EST UN BOUTON DE TRANCHE (NOTE ' + ev.num + ') : APPUYEZ SUR ' + NAVLBL[NAVNAMES[L.k]]); return true; }
    const c = cfg(pk); c.nav = Object.assign({}, c.nav || {}); delete c.nav.rew; delete c.nav.shift;
    for (const k in c.nav) if (c.nav[k] === ev.num) delete c.nav[k]; c.nav[NAVNAMES[L.k]] = ev.num;
    L.k++; if (L.k >= NAVNAMES.length) { M.navLearn = null; if (typeof UI !== 'undefined') UI.toast('BOUTONS DU BAS APPRIS'); }
    CTRL.saveSoon(); CTRL.emit('learn'); return true;
  }
  // ---------- moniteur ----------
  const NN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function log(pk, ch, st, d1, d2) {
    if (!M.monOn) return;
    let t;
    switch (st) {
      case 0x90: t = d2 ? 'NOTE ON  ' + NN[d1 % 12] + (Math.floor(d1 / 12) - 1) + ' (' + d1 + ') VÉL ' + d2 : 'NOTE OFF ' + d1; break;
      case 0x80: t = 'NOTE OFF ' + d1; break;
      case 0xB0: t = 'CC ' + d1 + ' = ' + d2; break;
      case 0xE0: t = 'PITCH BEND ' + (((d2 << 7) | d1) - 8192); break;
      case 0xC0: t = 'PROGRAMME ' + d1; break;
      case 0xD0: t = 'AFTERTOUCH ' + d1; break;
      case 0xA0: t = 'AFTERTOUCH NOTE ' + d1 + ' = ' + d2; break;
      default: t = st.toString(16);
    }
    M.mon.push({ pk, ch, t, at: performance.now() }); if (M.mon.length > 80) M.mon.splice(0, M.mon.length - 80); M.monRev++;
  }
  const active = (pk) => performance.now() - (M.act[pk] || -1e9) < 160;
  // [TRACK / SYNC / REMOTE] permissions par appareil, en entrée et en sortie.
  const videIn = (p) => { p.in.track = false; p.in.sync = false; p.in.remote = false; };
  const videOut = (p) => { p.out.track = false; p.out.sync = false; p.out.remote = false; };
  const pleinIn = (p) => { p.in.track = true; p.in.sync = false; p.in.remote = true; };
  const pleinOut = (p) => { p.out.track = true; p.out.sync = false; p.out.remote = true; };
  function setDevicePerm(key, sens, kind, on) {
    const c = cfg(key);
    const P = sens === 'out' ? c.out : c.in;
    if (!(kind in P)) return false;
    P[kind] = !!on;
    if (sens === 'in' && kind === 'track') c.jouer = on ? 1 : 0;
    if (sens === 'in' && !on && kind !== 'sync') relacherAppareil(key);
    if (kind === 'sync') { try { rafraichirSuivi(); } catch (e) { /* rien */ } }
    CTRL.saveSoon(); CTRL.emit('midi'); clockOutRefresh();
    return !!P[kind];
  }
  const setDeviceClock = (key, on) => setDevicePerm(key, 'out', 'sync', on);
  function setDeviceClockDelay(key, ms) {
    const v = Math.max(-500, Math.min(500, Math.round(+ms || 0)));
    cfg(key).out.clockDelayMs = v;
    CTRL.saveSoon();
    return v;
  }
  const setDeviceJouer = (key, on) => setDevicePerm(key, 'in', 'track', on);
  function setDeviceMode(key, mode) {
    const c = cfg(key);
    if (mode === 'smc') { c.type = 'smc'; c.classic = 0; }
    else if (mode === 'classique') { c.type = 'auto'; c.classic = 1; }
    else { c.type = 'auto'; c.classic = 0; }
    CTRL.saveSoon(); CTRL.emit('midi');
    return mode;
  }
  // [SOURCE EXT] change la source suivie ; un verrou d'une autre source est libéré aussitôt.
  function setSyncSourcePreference(key) {
    const k = String(key || '');
    if (!ST.sync) ST.sync = { link: false, linkStartStop: true, linkOffsetMs: 0, ext: false, extSource: '', extDelayMs: 0, repliRole: 'master' };
    ST.sync.extSource = k;
    if (M.syncSource && M.syncSource !== k) libererSource();
    CTRL.saveSoon(); CTRL.emit('midi'); rafraichirSuivi();
    return k;
  }
  // [FILTRE PAR APPAREIL] anciens réglages ON/OFF et IN/OUT : conservés comme raccourcis vers les cases.
  function setDeviceOn(key, on) {
    const c = cfg(key);
    if (!on) {
      if (cIn(key) || cOut(key)) { relacherAppareil(key); }
      videIn(c); videOut(c);
    } else {
      pleinIn(c); pleinOut(c);
    }
    CTRL.saveSoon(); CTRL.emit('midi'); clockOutRefresh();
    return cOn(key);
  }
  function setDeviceDir(key, dir) {
    const c = cfg(key);
    const d = (dir === 'in' || dir === 'out') ? dir : 'both';
    if (d === 'in') { pleinIn(c); videOut(c); }
    else if (d === 'out') { videIn(c); pleinOut(c); }
    else { pleinIn(c); pleinOut(c); }
    if (d === 'out') relacherAppareil(key);
    CTRL.saveSoon(); CTRL.emit('midi'); clockOutRefresh();
    return d;
  }
  function couperAppareils() {
    let n = 0;
    for (const d of devs.values()) {
      if (d.virtuel) continue;
      const c = cfg(d.key);
      if (cOn(d.key)) { relacherAppareil(d.key); videIn(c); videOut(c); n++; }
    }
    CTRL.saveSoon(); CTRL.emit('midi'); clockOutRefresh();
    return n;
  }
  function reactiverAppareils() {
    let n = 0;
    for (const d of devs.values()) {
      if (d.virtuel) continue;
      const c = cfg(d.key);
      if (!cOn(d.key)) { pleinIn(c); pleinOut(c); n++; }
    }
    CTRL.saveSoon(); CTRL.emit('midi'); clockOutRefresh();
    return n;
  }
  return {
    get disponible() { return disponibleMIDI(); }, get source() { return sourceMIDI(); },
    setMonitor(on) { M.monOn = !!on; }, get monOn() { return !!M.monOn; },
    get status() { return M.status; }, get ok() { return M.ok; }, get actif() { return M.ok && !M.off; }, get ins() { return M.ins; }, get outs() { return M.outs; }, get maps() { return M.maps; },
    get learning() { return M.learn; }, get mon() { return M.mon; }, get monRev() { return M.monRev; }, get clock() { return M.clock; }, get clockFollow() { return M.clockFollow; }, get smcSeen() { return M.smcSeen; },
    enable, setEnabled, bind, route, retarget, panic, envoyer, inject, virtual, removeVirtual, learnStart, learnCancel, forget, mapsFor, sigText, uncatch, ghost, keyOf, syncLeds, ledsOff, active,
    setDeviceOn, setDeviceDir, setDevicePerm, setDeviceClock, setDeviceClockDelay, setDeviceJouer, setDeviceMode, couperAppareils, reactiverAppareils,
    setSyncSourcePreference, get syncSourcePref() { return sourceExt(); },
    clockOutRefresh, clockOutStop, rafraichirSuivi, couperSuivi, verrouActif,
    get syncSource() { return M.syncSource; }, get syncSourceName() { return M.syncSourceName; }, get syncLockAge() { return M.syncSource ? performance.now() - M.syncLastPulse : null; },
    onNote(fn) { if (typeof fn !== 'function') return () => {}; abonnesNote.add(fn); return () => abonnesNote.delete(fn); },
    cfg, isSmcDev, roleOf, pageOf, testMeter, unknownFaders, navLearnStart, navLearnSkip, get navLearn() { return M.navLearn; }, NAVNAMES, NAVLBL, NAVDEF, get devices() { return devList(); },
    toggleSmcClav, clearSmcClav, get smcClav() { return smcClav; },
    zoneLearnStart() { M.zoneLearn = true; },
    exportMaps, importMaps, resetMaps() { M.maps = defaults(); CTRL.emit('learn'); CTRL.saveSoon(); },
    removeMap(m) { M.maps = M.maps.filter((x) => x !== m); CTRL.emit('learn'); CTRL.saveSoon(); },
    isSmcName, setSmcName(name, on) { ST.smcNames = Object.assign({}, ST.smcNames, { [name]: on }); bind(); CTRL.saveSoon(); },
    // [CONTRÔLEUR CLASSIQUE] « classique » = notes et CC traités comme un vrai clavier ; sinon table TAMBOUR (canaux 15/16)
    setClassic(key, on) { cfg(key).classic = on ? 1 : 0; CTRL.saveSoon(); CTRL.emit('midi'); },
    getClassic(key) { return !!cfg(key).classic; },
    test: { onMsg, perform, log, owner, src, devs, ledWant, dev, faderWant, clockOut } // pour les essais automatiques
  };
})();
