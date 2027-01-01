    // ================= [BOUCLE BPM] : LOOP + PITCH|TIME dans l'en-tête, tranches posées sur le motif =================
    // LOAD (DÉCOUPE AUTO) remplit la matrice de pads → LOOP pose les tranches SUR LE MOTIF à la longueur du loop :
    // sa durée au BPM du projet donne le nombre de mesures (16 pas de 1/16 par mesure, 1/8 au-delà de 4 mesures) et
    // chaque tranche est calée sur le pas le plus proche de son début dans le loop. C'est le séquenceur qui règle la
    // vitesse et cale la boucle sur le song.
    // Si le song joue, on ne l'arrête ni ne le relance pas : le motif est réécrit et la piste repart sur la grille.
    // PITCH = chaque tranche est rééchantillonnée pour tenir exactement dans son pas (la hauteur suit) ;
    // TIME = chaque tranche est étirée/compressée par WSOLA jusqu'à son pas (hauteur conservée).
    // Réglages sauvés dans la piste : p.loopOn (remis à 0 au rechargement), p.loopMode (0 PITCH, 1 TIME).
    const lpBtn = h('button', { class: 'lcdt ed-loop', type: 'button', 'aria-label': 'Boucle BPM : poser les tranches sur le motif et jouer au tempo' }, 'LOOP');
    const lpMode = h('button', { class: 'lcdt ed-loop-mode', type: 'button', 'aria-label': 'Suivi du tempo : PITCH (rééchantillonne) ou TIME (étire, hauteur conservée)' }, 'PITCH');
    const lpBox = h('span', { class: 'ed-gh-loop' }, lpBtn, lpMode);
    { const l = gh.querySelector('.ed-gh-left'); if (l) l.append(lpBox); }
    const lpState = { snap: {}, meta: {}, msg: '', msgUntil: 0 };

    // au chargement, une ancienne session ne garde pas LOOP allumé (le motif, lui, reste tel qu'il a été écrit)
    for (let li = 0; li < 8; li++) { const q = ETAT.kit && ETAT.kit.v[li]; if (q && q.p && (q.p.loopOn | 0) === 1) q.p.loopOn = 0; }

    // Les tranches sont les pads pleins de la banque de pads de la piste, dans l'ordre des pads (LOAD AUTO : A1 → D16).
    function lpSlices(kv) {
      const p = kv && kv.p; if (!p) return null;
      const B = typeof SMP !== 'undefined' ? SMP.get(p.bank) : null;
      if (!B || !B.pads || !B.zones) return null;
      const slices = []; let onset = 0;
      for (let k = 0; k < B.zones.length; k++) {
        const z = B.zones[k]; if (!z || !(z.smp >= 0)) continue;
        const S = B.samples && B.samples[z.smp]; if (!S || !S.buf) continue;
        const sr = S.buf.sampleRate, s0 = Math.max(0, z.s0 || 0);
        const n = Math.max(1, Math.min(S.buf.length, z.e0 || S.buf.length) - s0);
        slices.push({ k, note: SMP.PADN + k, sr, n, s0, onset, buf: S.buf });
        onset += n / sr;
      }
      return slices.length ? { B, slices, total: onset } : null;
    }
    function lpMsg(t) { lpState.msg = t; lpState.msgUntil = performance.now() + 1700; }
    // état visible des deux boutons ; appelé à chaque drawPat, donc une fois par image au plus
    function lpMaj() {
      const kv = ETAT.kit.v[ST.sel], p = (kv && kv.p) || {};
      const vis = !!kv && kv.type === 'sample';
      if (lpBox.style.display !== (vis ? '' : 'none')) lpBox.style.display = vis ? '' : 'none';
      lpBtn.classList.toggle('on', !!(p.loopOn | 0));
      const tx = (p.loopMode | 0) === 1 ? 'TIME' : 'PITCH';
      if (lpMode.textContent !== tx) lpMode.textContent = tx;
      lpMode.classList.toggle('time', tx === 'TIME');
      const now = performance.now(), msg = now < lpState.msgUntil ? lpState.msg : '';
      const bt = msg || 'LOOP'; if (lpBtn.textContent !== bt) lpBtn.textContent = bt;
      lpTick();
    }
    // changement de BPM : en PITCH les taux changent, en TIME les fenêtres changent → on refait les tampons (court répit)
    let lpBpmSeen = -1, lpBpmTmr = 0;
    function lpTick() {
      const bpm = +((TB.S && TB.S.bpm) || 0);
      if (bpm === lpBpmSeen) return;
      lpBpmSeen = bpm; clearTimeout(lpBpmTmr);
      let need = false; for (let i = 0; i < 8; i++) { const q = ETAT.kit.v[i]; if (q && q.type === 'sample' && q.p && (q.p.loopOn | 0) === 1) need = true; }
      if (!need) return;
      lpBpmTmr = setTimeout(() => {
        for (let i = 0; i < 8; i++) {
          const q = ETAT.kit.v[i];
          if (q && q.type === 'sample' && q.p && (q.p.loopOn | 0) === 1) {
            try { lpApplyMode(i); } catch (e) { console.warn('BOUCLE BPM', e); }
          }
        }
      }, 180);
    }

    // ---- DSP : couper et fondre, étirer par WSOLA (corrélation sur le mix mono, OLA Hann, tête brute) ----
    function lpFadeEnd(y, f) {
      f = Math.min(f, Math.floor(y.length * 0.25)); if (f < 2) return;
      for (let i = 0; i < f; i++) y[y.length - f + i] *= 0.5 + 0.5 * Math.cos(Math.PI * (i + 1) / f);
    }
    function lpShorten(chs, M, sr) {
      const out = [], f = Math.max(2, Math.round(sr * 0.008));
      for (const x of chs) { const y = new Float32Array(M); y.set(x.subarray(0, Math.min(M, x.length))); lpFadeEnd(y, f); out.push(y); }
      return out;
    }
    // Repli (tranche trop courte pour WSOLA) : boucle ping-pong sur la moitié de la queue.
    function lpPingPong(chs, M, sr) {
      const N = chs[0].length, T = Math.max(2, Math.floor(N / 2)), per = 2 * (T - 1), base = N - T;
      const out = [];
      for (const x of chs) {
        const y = new Float32Array(M); y.set(x); let j = N, k = 0;
        while (j < M) { const m = k % per, idx = base + (m < T ? T - 1 - m : m - T + 1); y[j++] = x[idx]; k++; }
        lpFadeEnd(y, Math.max(2, Math.round(sr * 0.01))); out.push(y);
      }
      return out;
    }
    // WSOLA multivoie dans les deux sens (M > N étire, M < N compresse) : corrèle sur le mix mono (même offset pour
    // L et R), OLA par Hann. La première demi-trame reste brute (~23 ms à 44,1 kHz). Rend null si trop court.
    function lpWsola(chs, M, sr) {
      const N = chs[0].length, nc = chs.length;
      let F = 2048; while (F > N / 2 && F > 512) F >>= 1;
      while (F >= M && F > 512) F >>= 1;
      if (F < 512 || N < 1024 || M <= F) return null;
      const Hs = F >> 1, R = M / N, Ha = Hs / R;
      if (!(Ha > 0)) return null;
      const W = new Float64Array(F); for (let i = 0; i < F; i++) W[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / F);
      const mono = new Float32Array(N);
      for (let c = 0; c < nc; c++) { const x = chs[c]; for (let i = 0; i < N; i++) mono[i] += x[i] / nc; }
      const delta = Math.min(Math.round(0.008 * sr), Hs);
      const nFrames = Math.max(1, Math.ceil((M - F) / Hs) + 1), qs = new Int32Array(nFrames);
      const dot = (q, t) => { let s = 0; for (let k = 0; k < Hs; k++) s += mono[q + k] * mono[t + k]; return s; };
      let prevQ = 0;
      for (let i = 1; i < nFrames; i++) {
        const nom = Math.round(i * Ha), maxQ = N - F, t = prevQ + Hs;
        let bestQ = Math.max(0, Math.min(maxQ, nom)), best = -Infinity;
        for (let d = -delta; d <= delta; d += 4) { const q = Math.max(0, Math.min(maxQ, nom + d)); const s = dot(q, t); if (s > best) { best = s; bestQ = q; } }
        const c0 = bestQ;
        for (let d = -3; d <= 3; d++) { const q = Math.max(0, Math.min(maxQ, c0 + d)); const s = dot(q, t); if (s > best) { best = s; bestQ = q; } }
        qs[i] = bestQ; prevQ = bestQ;
      }
      const outs = [], nrm = new Float64Array(M);
      for (let c = 0; c < nc; c++) outs.push(new Float32Array(M));
      for (let i = 0; i < nFrames; i++) {
        const q = qs[i], o = i * Hs;
        for (let k = 0; k < F; k++) { const j = o + k; if (j >= M) break; const w2 = W[k] * W[k]; nrm[j] += w2; for (let c = 0; c < nc; c++) outs[c][j] += chs[c][q + k] * w2; }
      }
      const f = Math.max(2, Math.round(sr * 0.01));
      for (let c = 0; c < nc; c++) {
        const y = outs[c];
        for (let i = 0; i < M; i++) y[i] = nrm[i] > 1e-8 ? y[i] / nrm[i] : 0;
        for (let i = 0; i < Hs; i++) y[i] = chs[c][i];   // tête brute (première demi-trame)
        lpFadeEnd(y, f);
      }
      return outs;
    }

    // TIME : chaque tranche est étirée/compressée jusqu'au pas suivant (1/16 au BPM courant, 1/8 au-delà de
    // 4 mesures), hauteur conservée.
    // Les résultats sont gardés par tranche et par longueur cible (6 au plus) ; la lecture utilise SMP.loopSetBufs.
    function lpPrepareTime(i) {
      const kv = ETAT.kit.v[i], p = kv && kv.p, meta = lpState.meta[i];
      if (!p || !meta) return false;
      const bpm = Math.max(20, +TB.S.bpm || 120), stepDur = (60 / bpm / 4) * (meta.div === 1 ? 2 : 1);
      const bufs = new Map();
      for (let j = 0; j < meta.parts.length; j++) {
        const a = meta.parts[j], fin = j + 1 === meta.parts.length ? meta.steps : meta.parts[j + 1].step;
        const M = Math.max(16, Math.round((fin - a.step) * stepDur * a.sr)), N = a.n;
        if (Math.abs(M - N) <= Math.max(8, Math.round(a.sr * 0.0005))) continue;   // même longueur : le son d'origine
        let c = a.cache.get(M);
        if (!c) {
          const chs = []; for (let k = 0; k < a.buf.numberOfChannels; k++) chs.push(a.buf.getChannelData(k).subarray(a.s0 || 0, (a.s0 || 0) + a.n));
          const out = lpWsola(chs, M, a.sr) || (M < N ? lpShorten(chs, M, a.sr) : lpPingPong(chs, M, a.sr));
          c = SMP.mkBuf(out, a.sr);
          a.cache.set(M, c); if (a.cache.size > 6) a.cache.delete(a.cache.keys().next().value);
        }
        bufs.set(a.k, c);
      }
      SMP.loopSetBufs(i, bufs);
      return true;
    }
    // PITCH : chaque tranche est rééchantillonnée pour tenir exactement jusqu'au pas suivant (playbackRate = durée source / fenêtre).
    function lpPreparePitch(i) {
      const kv = ETAT.kit.v[i], p = kv && kv.p, meta = lpState.meta[i];
      if (!p || !meta) return false;
      const bpm = Math.max(20, +TB.S.bpm || 120), stepDur = (60 / bpm / 4) * (meta.div === 1 ? 2 : 1);
      const rates = new Map();
      for (let j = 0; j < meta.parts.length; j++) {
        const a = meta.parts[j], fin = j + 1 === meta.parts.length ? meta.steps : meta.parts[j + 1].step;
        const fen = Math.max(0.001, (fin - a.step) * stepDur), src = a.n / a.sr;
        rates.set(a.k, Math.min(16, Math.max(0.01, src / fen)));
      }
      SMP.loopSetRates(i, rates);
      return true;
    }
    // Applique le mode courant à la piste i : PITCH (taux par tranche) ou TIME (tampons étirés par tranche).
    function lpApplyMode(i) {
      const kv = ETAT.kit.v[i], p = kv && kv.p; if (!p || !lpState.meta[i]) return false;
      if ((p.loopMode | 0) === 1) { SMP.loopSetRates(i, null); return lpPrepareTime(i); }
      SMP.loopSetBufs(i, null); return lpPreparePitch(i);
    }

    // Écrit le motif à la longueur du loop : sa durée au BPM courant donne le nombre de mesures (T.len = 16 pas
    // par mesure, grille 1/8 au-delà de 4 mesures pour rester dans les 64 pas du motif). Chaque tranche est posée
    // sur le pas le plus proche de son début dans le loop et tient jusqu'à la tranche suivante (fin du loop pour
    // la dernière). Si la grille n'a pas assez de pas pour toutes les tranches, repli « une tranche par pas ».
    function lpEngage(i) {
      const kv = ETAT.kit.v[i], p = kv && kv.p; if (!kv || kv.type !== 'sample' || !p) return false;
      const sl = lpSlices(kv);
      if (!sl) { lpMsg('LOAD AUTO'); return false; }
      const n = sl.slices.length;
      if (n > 64) { lpMsg('TROP DE TRANCHES'); return false; }
      const was = !!TB.playing, T = TB.S.pat.t[i];
      lpState.snap[i] = { s: T.s.map((x) => Object.assign({}, x)), len: T.len, div: T.div, mul: T.mul, tranches: p.tranches | 0, map: p.map | 0 };
      const bpm = Math.max(20, +TB.S.bpm || 120);
      let bars = Math.min(8, Math.max(1, Math.round(sl.total * bpm / 240)));
      let div = 0, stepDur = 60 / bpm / 4, steps = bars * 16;
      if (steps > 64) { div = 1; stepDur *= 2; steps = bars * 8; }
      const q = []; let prev = -1;
      for (let j = 0; j < n; j++) {
        let s = Math.max(0, Math.min(steps - 1, Math.round(sl.slices[j].onset / stepDur)));
        if (s <= prev) s = prev + 1;
        q.push(s); prev = s;
      }
      if (prev >= steps) {   // grille trop courte : repli « une tranche par pas » (comme avant)
        div = 0; stepDur = 60 / bpm / 4; steps = n;
        for (let j = 0; j < n; j++) q[j] = j;
      }
      const ns = Array.from({ length: 64 }, () => TB.seq.newStep());
      for (let j = 0; j < n; j++) {
        const s = sl.slices[j], fin = j + 1 < n ? q[j + 1] : steps;
        Object.assign(ns[q[j]], { on: 1, acc: 0, rat: 1, pr: 0, odds: 0, nt: s.note - kv.root, gt: Math.max(1, fin - q[j]) });
      }
      T.s = ns; T.len = steps; T.div = div; T.mul = 0;
      lpState.meta[i] = { spb: 16, steps, div, parts: sl.slices.map((s, j) => Object.assign({}, s, { step: q[j], cache: new Map() })) };
      TB.setParam(i, 'tranches', 0); TB.setParam(i, 'map', 1); TB.setParam(i, 'loopOn', 1);
      TB.commit(); TB.save(); patSig = ''; CTRL.emit('pattern', i);
      try { lpApplyMode(i); } catch (e) { console.warn('BOUCLE BPM', e); }
      if (was) { try { TB.seq.resync(i); } catch (e) { /* rien */ } }
      else { try { Promise.resolve(TB.play()).catch((e) => console.warn('BOUCLE BPM · PLAY', e)); } catch (e) { console.warn('BOUCLE BPM · PLAY', e); } }
      return true;
    }
    // Coupe LOOP : enlève les tampons/taux et remet le motif d'avant, SANS arrêter le song s'il tourne.
    function lpDisengage(i) {
      const kv = ETAT.kit.v[i], p = kv && kv.p; if (!p) return;
      const was = !!TB.playing, sn = lpState.snap[i];
      if (sn) { const T = TB.S.pat.t[i]; T.s = sn.s; T.len = sn.len; T.div = sn.div; T.mul = sn.mul; TB.setParam(i, 'tranches', sn.tranches | 0); TB.setParam(i, 'map', sn.map == null ? 1 : sn.map | 0); delete lpState.snap[i]; }
      delete lpState.meta[i];
      try { SMP.loopSetBufs(i, null); SMP.loopSetRates(i, null); } catch (e) { /* rien */ }
      TB.setParam(i, 'loopOn', 0);
      TB.commit(); TB.save(); patSig = ''; CTRL.emit('pattern', i);
      if (was) { try { TB.seq.resync(i); } catch (e) { /* rien */ } }
    }
    function lpTap() {
      const i = ST.sel, kv = ETAT.kit.v[i], p = kv && kv.p; if (!kv || kv.type !== 'sample' || !p) return;
      if ((p.loopOn | 0) === 1) { lpDisengage(i); return; }
      if (!lpSlices(kv)) { lpMsg('LOAD AUTO'); return; }
      lpEngage(i);
    }
    function lpModeTap() {
      const i = ST.sel, kv = ETAT.kit.v[i], p = kv && kv.p; if (!kv || kv.type !== 'sample' || !p) return;
      const v = (p.loopMode | 0) === 1 ? 0 : 1;
      TB.setParam(i, 'loopMode', v); TB.commit(); TB.save(); CTRL.emit('state', 'kit');
      if ((p.loopOn | 0) === 1) { try { lpApplyMode(i); } catch (e) { console.warn('BOUCLE BPM', e); } }
      lpMsg(v === 1 ? 'TIME' : 'PITCH');
    }
    press(lpBtn, { tap: lpTap, tip: 'LOOP : POSER LES TRANCHES SUR LE MOTIF À LA LONGUEUR DU LOOP (MESURES AU BPM) ET LIRE AVEC LE SONG' });
    press(lpMode, { tap: lpModeTap, tip: 'PITCH : CHAQUE TRANCHE TIENDRA DANS SON PAS EN CHANGEANT DE HAUTEUR — TIME : ÉTIRE/COMPRESSE SANS CHANGER LA HAUTEUR' });
