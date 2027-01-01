#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — garde-fous de la lecture en arrière-plan sur iPad.
 *
 * Trois pièces doivent rester réunies pour que le motif continue quand on revient à l'écran
 * d'accueil : la session et le mode audio (déjà vérifiés par tester-session-audio.js), une
 * horloge de séquenceur qui ne soit pas un minuteur de page, et un média réel qui retienne
 * le processus WKWebView. On vérifie aussi qu'aucun filet allOff de l'interface ne coupe
 * le son au blur ou au passage en arrière-plan.
 *
 * Usage : node outils/tester-audio-arriere-plan.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const transport = lire('sources/moteur/11-transport.js');
const contexte = lire('sources/moteur/04-contexte-audio.js');
const ui = lire('interface/ui-base.js');
const worklet = lire('moteur/engine/worklet.js');
const build = lire('scripts/build-ipa.sh');

// 1. L'horloge du séquenceur est portée par le fil de rendu audio, pas par setInterval.
assert.ok(worklet.includes('class TBHorloge extends AudioWorkletProcessor'),
  'le processeur tb-horloge doit exister dans le worklet assemblé');
assert.ok(worklet.includes("registerProcessor('tb-horloge',TBHorloge)"),
  'tb-horloge doit être enregistré');
assert.ok(worklet.includes('this.port.postMessage(0)'), 'tb-horloge doit poster un réveil au fil principal');
{
  // Exécute le vrai processeur avec un AudioWorkletProcessor minimal : 8 blocs = 1 message.
  const de = worklet.indexOf('class TBHorloge');
  const fin = worklet.indexOf("registerProcessor('tb-horloge',TBHorloge);", de);
  assert.ok(de >= 0 && fin > de, 'source du processeur tb-horloge introuvable');
  const source = worklet.slice(de, fin) + "registerProcessor('tb-horloge',TBHorloge);";
  let recu = null, messages = 0;
  class AudioWorkletProcessorMock { constructor() { this.port = { postMessage() { messages++; } }; } }
  new Function('AudioWorkletProcessor', 'registerProcessor', source)(
    AudioWorkletProcessorMock, (nom, classe) => { recu = { nom, classe }; });
  assert.strictEqual(recu.nom, 'tb-horloge');
  const h = new recu.classe({ processorOptions: { blocs: 8 } });
  for (let i = 0; i < 7; i++) assert.strictEqual(h.process(), true);
  assert.strictEqual(messages, 0, 'pas de message avant 8 blocs de 128 échantillons');
  assert.strictEqual(h.process(), true);
  assert.strictEqual(messages, 1, 'un message après 8 blocs (~21 ms à 48 kHz)');
  h.process(); assert.strictEqual(messages, 1, 'le compteur repart après le message');
}
assert.ok(transport.includes('new AudioWorkletNode(c,\'tb-horloge\''),
  'brancherHorlogeAudio doit créer un AudioWorkletNode tb-horloge');
assert.ok(transport.includes('n.connect(c.destination);   // sa sortie est toujours à zéro'),
  'le nœud d’horloge doit être connecté à la destination pour que process() soit appelé');
assert.ok(transport.includes('if(playing){sched();return;}'),
  'un tick du worklet doit appeler sched() seulement quand la lecture tourne');
assert.ok(transport.includes('if(timer==null)timer=setInterval(()=>sched(),25)'),
  'setInterval ne doit rester que comme repli quand l’horloge audio manque');
const lignePlay = transport.split('\n').find((l) => l.startsWith('async function play()'));
const ligneStop = transport.split('\n').find((l) => l.startsWith('function stop()'));
assert.ok(lignePlay && lignePlay.includes('horlogeArmer();sched();postClk();') && !lignePlay.includes('setInterval('),
  'play() doit armer l’horloge audio et ne plus créer de setInterval');
assert.ok(ligneStop && ligneStop.includes('horlogeDesarmer()'), 'stop() doit désarmer aussi le repli');
assert.ok(transport.includes('horlogeDesarmer();horlogeArmer();sched();postClk();'),
  'la reprise sur horloge MIDI doit aussi armer l’horloge audio');

// 2. Un HTMLAudioElement joue en boucle un WAV non nul : il retient le processus WKWebView en arrière-plan.
assert.ok(contexte.includes('a.loop=true'), 'le média de veille doit boucler');
assert.ok(contexte.includes('a.src=wavVeilleAudio()'), 'le média de veille doit jouer un vrai WAV (pas un src vide)');
assert.ok(contexte.includes('a.play()'), 'le média de veille doit être réellement lancé');
assert.ok(contexte.includes("a.setAttribute('playsinline','')"), 'le média de veille doit être playsinline');
assert.ok(/const x=\(\(i\*1103515245\+12345\)>>>16\)%3-1;v\.setInt16/.test(contexte),
  'le WAV de veille doit contenir des échantillons non nuls à niveau inaudible');
assert.ok(contexte.includes("navigator.audioSession.type='playback'") && contexte.includes('VEILLE_AUDIO'),
  'la session WebKit playback et la veille média doivent coexister');
assert.ok(contexte.includes('function etatArrierePlan()') && contexte.includes('veille média : WAV en boucle lancé'),
  'le journal doit pouvoir distinguer une build avec veille média et horloge worklet');
const dev = lire('interface/ui-dev.js');
assert.ok(dev.includes('arrierePlan: etatSecondPlan()') && dev.includes('arrierePlan: g(() => TB.arrierePlan'),
  'les événements de cycle de vie et le rapport doivent inclure l’état du moteur en arrière-plan');
assert.ok(lignePlay && lignePlay.startsWith('async function play(){veilleAudio();'),
  'play() doit lancer la veille média dans le même appel (geste utilisateur)');
assert.ok(/if \(!remote\) \{ try \{ if \(TB\.veilleAudio\) TB\.veilleAudio\(\); \}/.test(ui),
  'le pointerdown doit relancer la veille média dans le geste utilisateur');
assert.ok(/setplist UIBackgroundModes -json '\["audio"\]'/.test(build),
  'UIBackgroundModes audio doit rester déclaré par la compilation IPA');

// 3. Passer sur une autre appli ne coupe plus le son : plus de TB.allOff sur blur ni sur visibilitychange.
const lignesBlur = ui.split(/\r?\n/).filter((l) => l.includes("addEventListener('blur'") && l.includes('TB.allOff'));
const lignesCache = ui.split(/\r?\n/).filter((l) => l.includes("addEventListener('visibilitychange'") && l.includes('TB.allOff'));
assert.strictEqual(lignesBlur.length, 0, 'le blur ne doit plus appeler TB.allOff');
assert.strictEqual(lignesCache.length, 0, 'le passage en arrière-plan ne doit plus appeler TB.allOff');
assert.ok(ui.includes("le moteur AudioWorklet et la veille média continuent"), 'la continuité audio en arrière-plan doit rester explicite');

console.log('✓ audio arrière-plan : horloge AudioWorklet, veille média WAV et allOff protégé pendant la lecture');
