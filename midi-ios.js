/*
 * midi-ios.js — Web MIDI pour TAMBOUR dans l'app iOS (Capacitor 8)
 *
 * Safari et toutes les WebViews iOS n'ont pas Web MIDI. Ce fichier recrée
 * navigator.requestMIDIAccess() par-dessus le module natif
 * @eugabrielsilva/capacitor-midi-device (CoreMIDI), pour que le code MIDI
 * de TAMBOUR (MIDI learn, SMC-Mixer) fonctionne sans modification.
 *
 *  - Dans Chrome / Edge (Web MIDI natif) : ne fait rien.
 *  - Dans l'app iOS : installe le remplaçant.
 *
 * À charger AVANT les scripts de TAMBOUR :
 *   <script src="midi-ios.js"></script>
 *
 * Diagnostic : window.TambourMIDI.log (tableau de messages)
 * Compteurs : window.TambourMIDI.compteurs, remis à zéro par
 *             window.TambourMIDI.reinitialiserCompteurs()
 *
 * [MULTI-SOURCES] le plugin natif connecte toutes les entrées demandées et joint un
 * `sourceId` stable à chaque paquet. Le découpage MIDI (running status, SysEx incomplet)
 * est tenu PAR SOURCE ; un message ne peut plus être complété par les octets d'une autre.
 * [HORODATAGE] le paquet porte son heure CoreMIDI d'origine, convertie dans la base de
 * performance.now() par un décalage constant estimé sur les meilleurs trajets. L'heure
 * d'arrivée JavaScript ne sert qu'au repli d'un ancien plugin.
 * [SORTIES] les destinations CoreMIDI sont listées séparément et ciblées par leur
 * identifiant stable ; l'index d'une entrée n'est jamais utilisé comme index de sortie.
 */
(function () {
  'use strict';

  var T = (window.TambourMIDI = window.TambourMIDI || {});
  T.log = T.log || [];
  T.version = '2.0';
  // Compteurs de validation : ils portent sur les messages effectivement
  // délivrés à l'application, après découpage des paquets CoreMIDI.
  T.compteurs = { paquets: 0, noteOn: 0, noteOff: 0, sysex: 0, autres: 0 };
  T.reinitialiserCompteurs = function () {
    Object.keys(T.compteurs).forEach(function (k) { T.compteurs[k] = 0; });
  };
  function note(msg) {
    T.log.push(new Date().toISOString().slice(11, 19) + ' ' + msg);
    if (T.log.length > 80) T.log.shift();
    if (typeof T.onlog === 'function') { try { T.onlog(msg); } catch (e) { if (globalThis.journal && globalThis.journal.avertir) globalThis.journal.avertir('midi-ios', e); } }
  }

  // Session audio "lecture" : le son n'est pas coupé par le mode silencieux.
  try {
    if (navigator.audioSession && 'type' in navigator.audioSession) {
      navigator.audioSession.type = 'playback';
      note('Session audio : playback');
    }
  } catch (e) { if (globalThis.journal && globalThis.journal.avertir) globalThis.journal.avertir('midi-ios', e); }

  if (typeof navigator.requestMIDIAccess === 'function') {
    T.mode = 'natif';
    note('Web MIDI natif présent, pont inactif');
    return;
  }

  var Cap = window.Capacitor;
  var isNative = !!Cap && (
    (typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform()) ||
    Cap.isNative === true ||
    Cap.platform === 'ios' ||
    (typeof Cap.getPlatform === 'function' && Cap.getPlatform() === 'ios')
  );
  if (!isNative) {
    T.mode = 'aucun';
    note('Ni Web MIDI ni app native : MIDI indisponible');
    return;
  }

  /* ---------- Accès au module natif ---------- */

  function findPluginName() {
    var i, names = [];
    var headers = Cap.PluginHeaders || [];
    for (i = 0; i < headers.length; i++) names.push(headers[i].name);
    if (Cap.Plugins) names = names.concat(Object.keys(Cap.Plugins));
    for (i = 0; i < names.length; i++) {
      if (/midi/i.test(names[i])) return names[i];
    }
    note('Modules natifs vus : ' + (names.join(', ') || '(aucun)'));
    return null;
  }

  function makePlugin(name) {
    var p = Cap.Plugins && Cap.Plugins[name];
    if (p && typeof p.listMIDIDevices === 'function') return p;
    if (typeof Cap.registerPlugin === 'function') return Cap.registerPlugin(name);
    if (typeof Cap.nativePromise === 'function') {
      var call = function (method) {
        return function (opts) { return Cap.nativePromise(name, method, opts || {}); };
      };
      return {
        listMIDIDevices: call('listMIDIDevices'),
        listMIDIPorts: call('listMIDIPorts'),
        openDevice: call('openDevice'),
        sendMIDIMessage: call('sendMIDIMessage'),
        midiTiming: call('midiTiming'),
        initConnectionListener: call('initConnectionListener'),
        addListener: function (eventName, fn) {
          var id = Cap.nativeCallback(name, 'addListener', { eventName: eventName }, fn);
          return Promise.resolve({
            remove: function () {
              return Promise.resolve(id).then(function (cid) {
                return Cap.nativePromise(name, 'removeListener', { callbackId: cid, eventName: eventName });
              });
            }
          });
        }
      };
    }
    return null;
  }

  var pluginName = findPluginName();
  var plugin = pluginName ? makePlugin(pluginName) : null;
  // [HORODATAGE] Le pont natif récent sait programmer un envoi CoreMIDI à une date
  // (delayMs). On le sonde une fois : l'ancien binaire ne répond pas et garde le repli
  // setTimeout, qui au moins ne désynchronise pas l'horloge.
  var timestampsNatif = false;
  try {
    if (plugin && typeof plugin.midiTiming === 'function') {
      Promise.resolve(plugin.midiTiming()).then(function (r) {
        timestampsNatif = !!(r && r.timestamped);
      }).catch(function () { /* ancien pont */ });
    }
  } catch (e) { /* ancien pont */ }
  T.pluginName = pluginName;
  if (!plugin) {
    T.mode = 'erreur';
    note('Module MIDI natif introuvable');
    navigator.requestMIDIAccess = function () {
      return Promise.reject(new Error('Module MIDI natif introuvable'));
    };
    return;
  }
  T.plugin = plugin;
  T.mode = 'pont';
  note('Module MIDI : ' + pluginName);

  /* ---------- Petit EventTarget ---------- */

  function Emitter() { this._ls = {}; }
  Emitter.prototype.addEventListener = function (type, fn) {
    (this._ls[type] = this._ls[type] || []).push(fn);
    if (type === 'midimessage' && this._wantOpen) this._wantOpen();
  };
  Emitter.prototype.removeEventListener = function (type, fn) {
    var l = this._ls[type]; if (!l) return;
    var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1);
  };
  Emitter.prototype.dispatchEvent = function (ev) {
    var self = this, l = (this._ls[ev.type] || []).slice();
    ev.target = ev.currentTarget = self;
    var h = self['on' + ev.type];
    if (typeof h === 'function') { try { h.call(self, ev); } catch (e) { console.error(e); } }
    l.forEach(function (fn) { try { fn.call(self, ev); } catch (e) { console.error(e); } });
    return true;
  };
  Emitter.prototype._hasMidiListener = function () {
    return typeof this._onmidi === 'function' || (this._ls.midimessage || []).length > 0;
  };

  /* ---------- Ports ---------- */

  function makeInput(meta, index) {
    var port = new Emitter();
    port.id = 'in-' + meta.id;
    port.name = meta.name;
    port.manufacturer = '';
    port.version = '';
    port.type = 'input';
    port.state = 'connected';
    port.connection = 'closed';
    port.index = index;
    port._nativeId = meta.id;
    port._onmidi = null;
    Object.defineProperty(port, 'onmidimessage', {
      get: function () { return this._onmidi; },
      set: function (fn) { this._onmidi = fn; if (fn) openInput(this); },
      enumerable: true
    });
    port._wantOpen = function () { openInput(port); };
    port.open = function () { return openInput(port).then(function () { return port; }); };
    port.close = function () { port.connection = 'closed'; return Promise.resolve(port); };
    return port;
  }

  function makeOutput(meta, index) {
    var port = new Emitter();
    port.id = 'out-' + meta.id;
    port.name = meta.name;
    port.manufacturer = '';
    port.version = '';
    port.type = 'output';
    port.state = 'connected';
    port.connection = 'open';
    port.index = index;
    port._nativeId = meta.id;
    port.send = function (data, timestamp) {
      var bytes = Array.prototype.slice.call(data, 0);
      var delay = timestamp ? timestamp - performance.now() : 0;
      var doSend = function (retard) {
        if (port.state !== 'connected') return;
        // Le nouveau plugin privilégie destinationId ; l'ancien retombe sur deviceNumber.
        var opts = { data: bytes, destinationId: port._nativeId, deviceNumber: port.index };
        // Pont récent : CoreMIDI horodate lui-même l'émission (aucun timer JS dans le chemin).
        if (retard > 0) opts.delayMs = retard;
        plugin.sendMIDIMessage(opts)
          .catch(function (e) { note('Erreur envoi ' + port.name + ' : ' + (e && e.message)); });
      };
      if (delay > 1) {
        if (timestampsNatif) doSend(delay);
        else setTimeout(function () { doSend(0); }, delay);
      } else doSend(0);
    };
    port.clear = function () {};
    port.open = function () { return Promise.resolve(port); };
    port.close = function () { return Promise.resolve(port); };
    return port;
  }

  /* ---------- MIDIAccess ---------- */

  var access = new Emitter();
  access.inputs = new Map();
  access.outputs = new Map();
  access.sysexEnabled = false;
  T.access = access;

  var opened = [];       // entrées demandées par l'appli
  var openChain = Promise.resolve();
  var pendingFlush = null;
  var decodeStates = Object.create(null);

  // Les sources virtuelles (session réseau…) sont ouvertes en premier sans exclure les autres :
  // le plugin sait désormais connecter plusieurs entrées simultanément.
  function isVirtual(name) { return /network|réseau|session|virtual|iac/i.test(name) ? 1 : 0; }
  function sortOpened() {
    opened.sort(function (a, b) { return isVirtual(b.name) - isVirtual(a.name); });
  }

  function openInput(port) {
    if (opened.indexOf(port) < 0) opened.push(port);
    sortOpened();
    if (!pendingFlush) {
      pendingFlush = new Promise(function (resolve) {
        setTimeout(function () { pendingFlush = null; resolve(flushOpen()); }, 0);
      });
    }
    return pendingFlush;
  }

  function flushOpen() {
    opened.forEach(function (p) {
      if (p._nativeOpen) return;
      p._nativeOpen = true;
      openChain = openChain.then(function () {
        if (p.state !== 'connected') return;
        return plugin.openDevice({ sourceId: p._nativeId, deviceNumber: p.index }).then(function (r) {
          p.connection = 'open';
          note('Entrée ouverte : ' + p.name + ' (' + p._nativeId + ')');
          return r;
        });
      }).catch(function (e) {
        p._nativeOpen = false;
        note('Erreur ouverture ' + p.name + ' : ' + (e && e.message));
      });
    });
    return openChain;
  }

  // Après un branchement/débranchement, les identifiants restent prioritaires ; on redemande
  // l'ouverture de chaque port encore demandé. Le plugin ne déconnecte plus les autres sources.
  function reopenAll() {
    opened.forEach(function (p) { p._nativeOpen = false; });
    if (opened.length) openInput(opened[0]);
  }

  function normaliserCatalogue(r) {
    if (r && Array.isArray(r.sources)) {
      return {
        sources: r.sources,
        destinations: Array.isArray(r.destinations) ? r.destinations : []
      };
    }
    // Ancien plugin : noms seuls, sorties supposées dans le même ordre.
    var names = (r && r.value) || [];
    return {
      sources: names.map(function (name, i) { return { id: 'legacy-' + i + '-' + name, name: name }; }),
      destinations: names.map(function (name, i) { return { id: 'legacy-' + i + '-' + name, name: name }; })
    };
  }

  function lireCatalogues() {
    var f = typeof plugin.listMIDIPorts === 'function' ? plugin.listMIDIPorts : plugin.listMIDIDevices;
    return f.call(plugin).then(normaliserCatalogue);
  }

  function syncPorts(sources, destinations) {
    sources = Array.isArray(sources) ? sources : [];
    destinations = Array.isArray(destinations) ? destinations : [];
    var changed = [];
    var seenIn = {}, seenOut = {};

    sources.forEach(function (meta, i) {
      if (!meta || !meta.id) return;
      seenIn[meta.id] = true;
      var id = 'in-' + meta.id;
      var inp = access.inputs.get(id);
      if (!inp) {
        inp = makeInput(meta, i);
        access.inputs.set(id, inp);
        changed.push(inp);
      } else {
        inp.index = i; inp.name = meta.name; inp._nativeId = meta.id;
        if (inp.state !== 'connected') { inp.state = 'connected'; changed.push(inp); }
      }
    });

    // Catalogue des sorties indépendant : aucune hypothèse sur le nombre d'entrées.
    destinations.forEach(function (meta, i) {
      if (!meta || !meta.id) return;
      seenOut[meta.id] = true;
      var id = 'out-' + meta.id;
      var out = access.outputs.get(id);
      if (!out) {
        out = makeOutput(meta, i);
        access.outputs.set(id, out);
        changed.push(out);
      } else {
        out.index = i; out.name = meta.name; out._nativeId = meta.id;
        if (out.state !== 'connected') { out.state = 'connected'; changed.push(out); }
      }
    });

    [[access.inputs, seenIn], [access.outputs, seenOut]].forEach(function (pair) {
      var map = pair[0], seen = pair[1];
      Array.from(map.values()).forEach(function (p) {
        var nativeId = p._nativeId;
        if (!seen[nativeId]) {
          p.state = 'disconnected';
          p.connection = 'closed';
          map.delete(p.id);
          changed.push(p);
          if (p.type === 'input') {
            delete decodeStates[nativeId];
            opened = opened.filter(function (q) { return q !== p; });
          }
        }
      });
    });

    opened = opened.filter(function (p) { return p.state === 'connected'; });
    changed.forEach(function (p) {
      var ev = { type: 'statechange', port: p };
      access.dispatchEvent(ev);
      p.dispatchEvent({ type: 'statechange', port: p });
    });
    return changed.length;
  }

  /* ---------- Messages entrants ---------- */

  var TYPES = {
    noteoff: 0x80, noteon: 0x90, polyaftertouch: 0xa0, controlchange: 0xb0,
    programchange: 0xc0, channelaftertouch: 0xd0, pitchbend: 0xe0
  };

  function toBytes(m) {
    if (!m) return null;
    if (m.data && m.data.length) return Uint8Array.from(m.data);
    var t = TYPES[String(m.type || '').toLowerCase()];
    if (t === undefined) return null;
    var ch = ((m.channel || 1) - 1) & 15;
    var s = t | ch;
    switch (t) {
      case 0x80: case 0x90: return Uint8Array.of(s, m.note & 127, m.velocity & 127);
      case 0xa0: return Uint8Array.of(s, m.note & 127, m.pressure & 127);
      case 0xb0: return Uint8Array.of(s, m.controller & 127, m.value & 127);
      case 0xc0: return Uint8Array.of(s, m.program & 127);
      case 0xd0: return Uint8Array.of(s, m.pressure & 127);
      case 0xe0: { var v = (m.pitchBend | 0) + 8192; return Uint8Array.of(s, v & 127, (v >> 7) & 127); }
    }
    return null;
  }

  // [HORODATAGE] CoreMIDI et performance.now() sont deux compteurs monotones du même appareil,
  // à un décalage constant près. L'observation performance.now() − réception native inclut le
  // trajet du pont : on garde la PLUS PETITE, qui s'approche du décalage réel sans le dépasser.
  // L'horodatage du paquet, plus ancien que sa réception, retrouve ainsi sa place dans la base
  // performance.now() sans la gigue de dispatch vers le fil JavaScript.
  T.hostOffset = null;
  function horodatagePerformance(m, now) {
    if (!Number.isFinite(m.timestampMs) || !Number.isFinite(m.receivedHostMs)) return now;
    var observation = now - m.receivedHostMs;
    if (T.hostOffset == null || observation < T.hostOffset) T.hostOffset = observation;
    var ts = m.timestampMs + T.hostOffset;
    if (!Number.isFinite(ts)) return now;
    if (ts > now + 2) ts = now;                 // paquet annoncé dans le futur : repli sûr
    if (ts < now - 5000) ts = now - 5000;       // très vieux paquet : ne pas fausser les intervalles
    return ts;
  }

  function nouvelEtat(port, sourceId) {
    return {
      port: port, sourceId: sourceId || '',
      enCours: null, attendus: 0, dernier: 0, sysex: false, sysexData: []
    };
  }
  function viderMessage(etat) { etat.enCours = null; etat.attendus = 0; }

  function emettreMessage(etat, bytes, timeStamp, receivedTime) {
    var target = etat && etat.port;
    if (!target || target.state !== 'connected' || !target._hasMidiListener()) return;
    var statut = bytes[0] & 0xF0;
    if (statut === 0x90 && bytes[2] > 0) T.compteurs.noteOn++;
    else if (statut === 0x80 || (statut === 0x90 && bytes[2] === 0)) T.compteurs.noteOff++;
    else if (statut === 0xF0) T.compteurs.sysex++;
    else T.compteurs.autres++;
    target.dispatchEvent({
      type: 'midimessage', data: bytes, timeStamp: timeStamp,
      receivedTime: receivedTime == null ? performance.now() : receivedTime
    });
  }

  function longueurMessage(status) {
    if (status >= 0xF0) {
      if (status === 0xF1 || status === 0xF3) return 1;
      if (status === 0xF2) return 2;
      return 0;                       // F6 et les statuts sans donnée sont émis seuls
    }
    var h = status & 0xF0;
    return (h === 0xC0 || h === 0xD0) ? 1 : 2;
  }

  // [DÉCODAGE PAR SOURCE] l'état (running status, message en cours, SysEx) appartient à `etat`.
  // Deux sources entrelacées ne partagent plus aucun octet. Un message réel (F8…FF) peut
  // s'intercaler entre le statut et les données d'un message de canal.
  function decoderOctets(etat, bytes, timeStamp, receivedTime) {
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      if (b >= 0xF8) { emettreMessage(etat, Uint8Array.of(b), timeStamp, receivedTime); continue; }
      if (etat.sysex) {
        if (b === 0xF7) {
          etat.sysex = false;
          emettreMessage(etat, Uint8Array.from([0xF0].concat(etat.sysexData, [0xF7])), timeStamp, receivedTime);
          etat.sysexData = [];
        } else if (b < 0x80) etat.sysexData.push(b);
        continue;
      }
      if (b === 0xF0) { etat.sysex = true; etat.sysexData = []; viderMessage(etat); etat.dernier = 0; continue; }
      if (b >= 0x80) {
        if (b >= 0xF0) etat.dernier = 0;
        else etat.dernier = b;
        var len = longueurMessage(b);
        if (!len) {
          etat.enCours = null; etat.attendus = 0;
          if (b === 0xF6) emettreMessage(etat, Uint8Array.of(b), timeStamp, receivedTime);
          continue;
        }
        etat.enCours = [b]; etat.attendus = len + 1; continue;
      }
      if (!etat.enCours) {
        if (!etat.dernier) continue;
        etat.enCours = [etat.dernier];
        etat.attendus = longueurMessage(etat.dernier) + 1;
      }
      etat.enCours.push(b);
      if (etat.enCours.length >= etat.attendus) {
        emettreMessage(etat, Uint8Array.from(etat.enCours), timeStamp, receivedTime);
        etat.enCours = null; etat.attendus = 0;
      }
    }
  }

  function onNativeMessage(m) {
    var bytes = toBytes(m);
    if (!bytes) return;
    T.received = (T.received || 0) + 1;
    T.compteurs.paquets++;
    var nowPerf = performance.now();
    var when = horodatagePerformance(m, nowPerf);
    var sourceId = String(m.sourceId || '');
    var port = null, key = '';
    if (sourceId) {
      port = access.inputs.get('in-' + sourceId) || null;
      if (!port || port.state !== 'connected') return;
      key = sourceId;
    } else {
      // Ancien plugin sans identifiant de source : comportement précédent, une seule entrée.
      for (var i = opened.length - 1; i >= 0; i--) {
        if (opened[i].state === 'connected' && opened[i]._hasMidiListener()) { port = opened[i]; break; }
      }
      if (!port) return;
      key = 'legacy';
    }
    var etat = decodeStates[key];
    if (!etat) etat = decodeStates[key] = nouvelEtat(port, sourceId);
    etat.port = port;
    decoderOctets(etat, bytes, when, nowPerf);
  }

  /* ---------- Démarrage ---------- */

  var ready = null;
  function refreshPorts() {
    return lireCatalogues().then(function (c) {
      syncPorts(c.sources, c.destinations);
      reopenAll();
      return access;
    });
  }

  function start() {
    if (ready) return ready;
    ready = Promise.resolve()
      .then(function () { return plugin.addListener('MIDI_MSG_EVENT', onNativeMessage); })
      .then(function () {
        return plugin.addListener('MIDI_CON_EVENT', function (r) {
          note('Changement de connexion');
          if (r && Array.isArray(r.sources)) {
            syncPorts(r.sources, r.destinations || []);
            reopenAll();
          } else {
            refreshPorts();
          }
        });
      })
      .then(function () {
        if (typeof plugin.initConnectionListener === 'function') {
          return plugin.initConnectionListener().catch(function (e) {
            note('initConnectionListener : ' + (e && e.message));
          });
        }
      })
      .then(function () { return lireCatalogues(); })
      .then(function (c) {
        note('Entrées : ' + (c.sources.map(function (p) { return p.name; }).join(', ') || '(aucune)'));
        note('Sorties : ' + (c.destinations.map(function (p) { return p.name; }).join(', ') || '(aucune)'));
        syncPorts(c.sources, c.destinations);
        return access;
      })
      .catch(function (e) {
        note('Erreur démarrage : ' + (e && e.message));
        ready = null;
        throw e;
      });
    return ready;
  }

  T.refresh = function () { return refreshPorts(); };
  // Force l'ouverture d'une entrée supplémentaire sans déconnecter les autres.
  T.openOnly = function (index) {
    return plugin.openDevice({ deviceNumber: index }).then(function () {
      note('Entrée demandée par index : #' + index);
    });
  };

  navigator.requestMIDIAccess = function (options) {
    if (options && options.sysex) note('SysEx demandé : transmis tel quel par le pont');
    return start();
  };

  note('Pont Web MIDI iOS installé (sources multiples, horodatage, sorties séparées)');
})();
