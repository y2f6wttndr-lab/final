// ============ [ARRIÈRE-PLAN] HORLOGE DE PROGRAMMATION ============
// Un processeur qui ne traite aucun son : il poste un message au fil principal à chaque lot de
// blocs de 128 échantillons. Le séquenceur s'en sert pour appeler sched() au lieu d'un
// setInterval, que WebKit ralentit (1 à 2 s) dès que la page est cachée. Le process() étant
// appelé par le fil de rendu audio, il continue tant que l'AudioContext tourne, même en
// arrière-plan. La sortie reste à zéro : ce nœud ne colore jamais le mix.
class TBHorloge extends AudioWorkletProcessor{
 constructor(options){super();const o=(options&&options.processorOptions)||{};this.periode=Math.max(1,(o.blocs|0)||8);this.n=0;}
 process(){if(++this.n>=this.periode){this.n=0;this.port.postMessage(0);}return true;}
}
registerProcessor('tb-horloge',TBHorloge);
