/* TAMBOUR·5 — moteur · Transport : programmation (sched), lecture, arrêt, horloge des effets, tempo.
 * Morceau du moteur : assemblé avec les autres dans www/moteur/moteur.js par « node outils/assembler.js » (voir sources/moteur/LISEZMOI.md).
 */
function nextBar(){const q=master.tick%16;return master.next+(q?16-q:0)*base16();}
// [ARRIÈRE-PLAN · HORLOGE] Le séquenceur était réveillé par setInterval(25 ms). Une page cachée par
// WebKit voit ses minuteurs JS ramenés à 1–2 s : l'horizon de 160–260 ms s'épuise, plus rien n'est
// programmé, puis schedTo rattrape tout d'un coup au réveil. On fait désormais battre l'horloge dans
// l'AudioWorklet tb-horloge (fil de rendu audio) : son port.postMessage réveille le fil principal
// sans passer par les minuteurs. setInterval ne sert plus que de repli si le processeur n'existe pas.
let HORLOGE=null;
function brancherHorlogeAudio(c){
 try{
  if(!c||!c.audioWorklet)return false;
  const n=new AudioWorkletNode(c,'tb-horloge',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1],processorOptions:{blocs:8}});
  n.connect(c.destination);   // sa sortie est toujours à zéro (process n'écrit rien) ; connecté pour être rendu
  n.port.onmessage=()=>{
   if(O||ctx!==c||G!==LIVE)return;
   if(playing){sched();return;}
   if(typeof ARPS!=='undefined'&&ARPS.some(A=>A.run))arpSched(ctx.currentTime+.1);   // arpège tenu, transport à l'arrêt
  };
  HORLOGE={node:n};
  try{if(typeof DEV!=='undefined'&&DEV.note)DEV.note('son','horloge audio : AudioWorklet tb-horloge (8 blocs, '+ (8*128000/c.sampleRate).toFixed(1) +' ms)');}catch(e){/* rien */}
  return true;
 }catch(e){HORLOGE=null;if(globalThis.journal&&globalThis.journal.grave)globalThis.journal.grave('moteur-11-transport',e);return false;}
}
function horlogeArmer(){if(HORLOGE&&HORLOGE.node)return true;if(timer==null)timer=setInterval(()=>sched(),25);return false;}
function horlogeDesarmer(){if(timer!=null){clearInterval(timer);timer=null;}}
// [LANCEMENT] quand le pattern demandé part : 0 LIBRE (au pas suivant, sans revenir au début), 1 au temps suivant (sans revenir au début),
// 2 / 3 / 4 = à la prochaine mesure, 2 mesures, 4 mesures (le pattern repart du début), 5 = à la fin du pattern en cours
const LAUNCH_N=['LIBRE','1 TEMPS','1 MESURE','2 MESURES','4 MESURES','FIN DU PATTERN'];
function launchAt(){const m=S.launch==null?2:S.launch|0,cyc=16*Math.ceil(Math.max(...S.pat.t.map(x=>x.len))/16),q=[1,4,16,32,64,cyc][m]||16,
 rel=m===5?master.c0:0,r=((master.tick-rel)%q+q)%q;return master.next+(r?q-r:0)*base16();}
function onCycle(t){master.cyc++;const kv=S.kit.v[4];if(kv.p.lang>0&&kv.p.loop>0&&master.cyc%kv.p.loop==0)post(4,{y:'syl',i:0,t});}
function sched(hz){extRampeDecalage();hz=hz==null?ctx.currentTime+lookAhead():hz;if(!O)postPfxCfg();
 if(pend>=0){const tb=launchAt();if(tb<hz){schedTo(tb);const k=pend;pend=-1;swapPat(k);if((S.launch==null?2:S.launch|0)>=2){trk.forEach(r=>{r.tick=0;r.next=tb;r.lk=null;r.cp=0;r.cs=0;r.cyc=0;r.con=0});master.c0=master.tick;master.cyc=0;}emit({type:'slot',k,t:tb});if(typeof djTam2Go==='function')djTam2Go(tb);}}
 schedTo(hz);}
function schedTo(hz){
 while(master.next<hz){const cyc=16*Math.ceil(Math.max(...S.pat.t.map(x=>x.len))/16);
  const mt=master.tick-master.c0;if(mt>0&&mt%cyc==0)onCycle(master.next);if(master.tick%4==0){emit({t:master.next,type:'beat'});if(!O&&METRO.mode&&(METRO.mode==1||recFlag))click(master.next,master.tick%16==0);}master.tick++;master.next+=base16();}
 S.pat.t.forEach((T,i)=>{const r=trk[i];if(!isFinite(r.next))r.next=master.next;let guard=0;while(r.next<hz&&guard++<4096)stepTrack(i,T,r);});
 if(!O){lfoAdvance(ctx.currentTime);applyCont(ctx.currentTime);arpSched(hz);}}
function begin(t0){trk.forEach(r=>{r.tick=0;r.next=t0;r.lk=null;r.cp=0;r.cs=0;r.cyc=0;r.con=0});master.tick=0;master.c0=0;master.cyc=0;master.next=t0;
 lfoAdvance(ctx.currentTime);if(S.kit.lfo.sync)lfoSt.ph=-(t0-lfoSt.t)*lfoHz();}
function prime(){for(let v=0;v<NV;v++){if(LAST.has(v)||S.kit.v[v].type!='drum')continue;const T=S.pat.t[v],st=T.s.slice(0,T.len).find(x=>x.on);if(!st)continue;const kv=S.kit.v[v],P={algo:kv.algo,mode:kv.mode,nt:(st.nt||0)+(st.tr||0),q:S.quant};for(const k of RK)P[k]=clamp(kv.p[k]);getBuf(v,P,false);}}
async function play(){veilleAudio();await init();await sessionLecture();if(playing)stop();prime();begin(ctx.currentTime+.08);playing=1;if(typeof djTam2Go==='function')djTam2Go(master.next);arpResync();horlogeArmer();sched();postClk();}
function stop(){playing=0;horlogeDesarmer();allOff();curLock.fill(null);if(pend>=0){const k=pend;pend=-1;swapPat(k);}postClk();arpEnsure();}
// [interface] tempo et origine de la grille pour les effets calés sur le tempo (effets de jeu, LFO des inserts)
const pfxCfg=()=>Object.assign(pfxpDef(),S.kit.pfxp||{},{shuf:S.pat.shuf||0});let pfxSig='';
function postPfxCfg(){if(!G||!G.pfx)return;const c=pfxCfg(),s=JSON.stringify(c);if(G===LIVE&&s===pfxSig)return;if(G===LIVE)pfxSig=s;G.pfx.port.postMessage({y:'cfg',cf:c});if(G.djfx)G.djfx.port.postMessage({y:'cfg',cf:c});}
function postClk(){if(!G||O||!ctx)return;const run=playing?1:0,t0=run?master.next-master.tick*base16():ctx.currentTime,m={y:'clk',bpm:S.bpm,t0,run,shuf:S.pat.shuf||0};
 if(G.pfx)G.pfx.port.postMessage(m);if(G.djfx)G.djfx.port.postMessage(m);for(const V of G.V)if(V.ins)V.ins.port.postMessage(m);
 // les platines DJ reçoivent la même horloge (PLL de phase du worklet tb-deck) : appel à 25-dj.js (même portée, déclaration hissée)
 postClkDj();}
function resyncTrack(i){if(!playing)return;const T=S.pat.t[i],r=trk[i],k=DIVS[T.div]/MULS[T.mul],p=master.tick-master.c0;r.tick=Math.max(0,Math.ceil(p/k-1e-6));r.next=master.next+(r.tick*k-p)*base16();r.cs=r.tick;}
function setBpm(b){if(BPM_VERROU)return;S.bpm=clamp(b,20,420);applyParamsSoon();postClk();}
// [HORLOGE MIDI] suivre un maître : F8 = 24 impulsions par noire · FA départ · FB reprise · FC arrêt · F2 position (double croches)
// Les impulsions arrivent HORODATÉES par le pilote (e.timeStamp, même base que performance.now()) : le tempo se mesure sur cet
// horodatage (sans la gigue des minuteurs), la phase se ramène sur l'horloge audio. À chaque double croche (6 impulsions) on mesure
// l'écart de phase et on le rattrape par de petites corrections bornées (jamais de saut) ; au-delà d'un quart de temps on ré-ancre.
const EXT={on:0,wait:0,cont:0,n:0,p0:0,lastAt:0,per:[],horsPer:0,pos:0,posSet:0,err:[],bpmSet:0,bpmE:0,bpmB:0,offB:[],offI:0,off:0,rawOff:0,offAcquis:0,offHors:0,offSauts:0,tsMode:-1,anc:0,trans:0,transN:0,decalageMs:0,decalageCible:0,rampeT:0};
try{ if(typeof STORE!=='undefined'&&STORE.lireTexte){const v=+STORE.lireTexte('tambour5.midiOffset');if(Number.isFinite(v)){EXT.decalageMs=Math.max(-200,Math.min(200,Math.round(v)));EXT.decalageCible=EXT.decalageMs;}} }catch(e){/* rien */}
const extMed=(a)=>{const s=a.slice().sort((x,y)=>x-y),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;};
function extVide(){EXT.wait=0;EXT.per=[];EXT.horsPer=0;EXT.err=[];EXT.lastAt=0;EXT.bpmSet=0;EXT.bpmE=0;EXT.bpmB=0;EXT.offB=[];EXT.offI=0;EXT.off=0;EXT.rawOff=0;EXT.offAcquis=0;EXT.offHors=0;EXT.offSauts=0;EXT.tsMode=-1;EXT.anc=0;EXT.trans=0;EXT.transN=0;EXT.rampeT=0;}
// [SYNCHRO · CORRESPONDANCE PERF ↔ CURRENTTIME] perf − currentTime×1000 forme une dent de scie (le minimum
// tombe juste après la mise à jour d'un bloc audio). Un saut de currentTime (interruption, reprise, changement
// de route, contexte recréé) décale ce minimum : la fenêtre de 32 mesures restait polluée, et dans extPulse le
// lissage 0,002 par impulsion mettait ~40 s à rejoindre la nouvelle valeur (constat iPad 6 du 2027-01-01).
// On détecte donc le saut : au-delà du seuil, quand currentTime avance trop, ré-acquisition immédiate ; quand
// il retarde (minimal périmé), on attend 3 mesures consécutives pour ne pas réagir à un simple retard d'un bloc.
// Le seuil vaut au moins 30 ms et 3 × baseLatency : l'amplitude de la dent de scie de currentTime (≈ 20 ms
// sur l'iPad 6) reste dans la tolérance normale, sans déclencher de fausses ré-acquisitions.
const OFFSET_SEUIL=30, OFFSET_CONFIRM=3;   // millisecondes (off = performance.now() − currentTime × 1000)
function seuilSautOffset(){const b=ctx&&Number.isFinite(ctx.baseLatency)?ctx.baseLatency:0;return Math.max(OFFSET_SEUIL,3*b*1000);}
// etat : {brut, i, off, acquis, hors, sauts} + {temps} quand la fenêtre expire par âge.
// acq = mesures avant la première acquisition ; lissage = 0 (position audible) ou 0,05 (EXT).
// Retourne l'offset courant (0 tant que l'acquisition n'est pas faite).
// [FENÊTRE TEMPORELLE] Avec `temps` et `ageMax`, les échantillons plus vieux que ageMax sont
// ignorés : à ~2 appels/s (sonde DÉVELOPPEUR) une fenêtre de 32 appels gardait un minimum
// vieux de ~16 s, d'où les pics de beatAudible−beat de l'iPad 6 quand l'horloge audio dérive
// lentement (~3 ms/s). À 60 Hz (LINK) le plafond de 32 échantillons reste le facteur limitant.
function majOffsetPerfCtx(etat,raw,acq,lissage,seuil,maintenant,ageMax){
 const TOL=seuil>0?seuil:OFFSET_SEUIL;
 let saut=!!etat.acquis&&raw<etat.off-TOL;
 if(etat.acquis&&!saut){
  if(raw>etat.off+TOL){
   etat.hors=(etat.hors||0)+1;
   if(etat.hors<OFFSET_CONFIRM)return etat.off;   // candidat : on ne pollue pas la fenêtre
   saut=true;
  }else etat.hors=0;
 }
 if(saut){
  etat.brut=[raw];if(etat.temps)etat.temps=[maintenant||0];etat.i=0;etat.hors=0;etat.sauts=(etat.sauts||0)+1;
  // EXT ré-acquiert sur 16 impulsions ; la position audible suit tout de suite.
  etat.acquis=acq<=1;etat.off=acq>1?0:raw;
  return etat.off;
 }
 const B=etat.brut,T=etat.temps;
 if(B.length<32){B.push(raw);if(T)T.push(maintenant||0);}
 else{B[etat.i]=raw;if(T)T[etat.i]=maintenant||0;etat.i=(etat.i+1)%32;}
 const limite=(T&&ageMax>0)?(maintenant||0)-ageMax:-Infinity;
 let m=Infinity,frais=0;
 for(let k=0;k<B.length;k++){
  if(T&&ageMax>0&&T[k]<limite)continue;
  frais++;if(B[k]<m)m=B[k];
 }
 if(frais===0)m=raw;
 if(!etat.acquis){if(frais>=acq){etat.off=m;etat.acquis=true;}return etat.off;}
 if(lissage>0)etat.off=etat.off+(m-etat.off)*lissage;else etat.off=m;
 return etat.off;
}
// [SYNCHRO · TEMPO DU MAÎTRE] 0 = tempo libre. Quand il est posé (LINK ESCLAVE ou SYNCHRO MIDI),
// le tempo appartient au maître : un song/pattern chargé avec un autre BPM ne l'emporte jamais,
// pas même un instant, et un réglage local ne peut pas faire sauter la grille.
let BPM_VERROU=0;
function verrouBpm(b){b=b>0?clamp(+b,20,420):0;if(b===BPM_VERROU)return;BPM_VERROU=b;
 if(b&&Math.abs(S.bpm-b)>.0001){S.bpm=b;applyParamsSoon();postClk();}}
function extFollow(on){on=on?1:0;if(EXT.on===on)return;EXT.on=on;extVide();if(!on)verrouBpm(0);}
function extSpp(v){EXT.pos=Math.max(0,v|0);EXT.posSet=1;}
function extStart(){if(!EXT.on)return;init();if(playing)stop();EXT.cont=0;EXT.n=0;extVide();EXT.decalageMs=EXT.decalageCible;EXT.wait=1;}
function extCont(){if(!EXT.on||playing)return;init();EXT.cont=1;EXT.n=0;extVide();EXT.decalageMs=EXT.decalageCible;EXT.wait=1;}
function extStop(){if(!EXT.on)return;EXT.wait=0;if(playing)stop();}
// la lecture part (ou repart) sur cette impulsion ; une position reçue par F2 avant le départ est prise en compte
function extRun(tp){
 if(!EXT.cont){prime();begin(tp);}
 if(EXT.posSet){master.tick=EXT.pos|0;EXT.posSet=0;}
 playing=1;master.next=tp;EXT.p0=master.tick;
 S.pat.t.forEach((T,i)=>resyncTrack(i));arpResync();
 // [DÉCALAGE MIDI] positif = avance cet iPad, négatif = le retarde.
 if(EXT.decalageMs) djShiftTransport(-EXT.decalageMs/1000);
 horlogeDesarmer();horlogeArmer();sched();postClk();
}
// [DÉCALAGE MIDI] réglage local du suiveur MIDI (même logique de signe que LINK :
// positif = avance cet iPad). En lecture, la valeur courante rejoint la cible par
// petits pas dans extRampeDecalage() (appelé par sched), pour rester fluide.
function extDecalage(ms){
 if(ms==null) return EXT.decalageCible;
 const v=Math.max(-200,Math.min(200,Math.round(+ms||0)));
 EXT.decalageCible=v;
 if(!EXT.on||!playing){EXT.decalageMs=v;EXT.rampeT=0;}
 return v;
}
// Rampe de phase : 0,10 s de décalage par seconde, par pas de quelques ms.
// Le décalage reste ainsi réglable en direct, sans saut sec de la grille.
function extRampeDecalage(){
 if(!EXT.on||!playing||!ctx){EXT.decalageMs=EXT.decalageCible;return;}
 if(EXT.decalageMs===EXT.decalageCible){EXT.rampeT=ctx.currentTime;return;}
 const t=ctx.currentTime,dt=EXT.rampeT?Math.max(0,Math.min(.1,t-EXT.rampeT)):.02;
 EXT.rampeT=t;
 let delta=(EXT.decalageCible-EXT.decalageMs)/1000;
 const maxPas=Math.min(.003,Math.max(.0002,.10*dt));
 if(delta>maxPas)delta=maxPas;else if(delta<-maxPas)delta=-maxPas;
 let v=EXT.decalageMs+delta*1000;
 if(Math.abs(v-EXT.decalageCible)<.01)v=EXT.decalageCible;
 EXT.decalageMs=v;
 if(delta)djShiftTransport(-delta);
}
// t = DOMHighResTimeStamp du pilote MIDI (performance.now) ; sans t : heure d'arrivée (ctx.currentTime), comportement d'avant.
function extPulse(t){
 if(!EXT.on||!ctx)return;
 // heure audio de la phase : l'horodatage du pilote est ramené sur ctx.currentTime. currentTime est rafraîchi par blocs (≈10 ms
 // ici) : « performance.now() − currentTime × 1000 » oscille donc ; on en garde le minimum récent, la vraie correspondance des
 // deux horloges (acquise sur les 16 premières impulsions, puis suivie à pas minuscules). Sans cela la conversion ajouterait
 // une gigue de plusieurs ms à chaque impulsion.
 const now=ctx.currentTime,perf=performance.now();let when,hasT=t!=null;
  if(hasT){const raw=perf-now*1000;
   EXT.rawOff=raw;
   const st={brut:EXT.offB,i:EXT.offI,off:EXT.off,acquis:!!EXT.offAcquis,hors:EXT.offHors||0,sauts:EXT.offSauts||0};
   majOffsetPerfCtx(st,raw,16,.05,seuilSautOffset());
   EXT.offB=st.brut;EXT.offI=st.i;EXT.off=st.off;EXT.offAcquis=st.acquis?1:0;EXT.offHors=st.hors;EXT.offSauts=st.sauts;
   // la dérive réelle (≈ 4 ms/s sur l'iPad 6) est suivie à 0,05 par impulsion ; un saut franc est repris
   // par majOffsetPerfCtx (ré-acquisition rapide au lieu de 40 s de lissage)
   const off=EXT.off;
   // avant que la correspondance soit connue : formule simple (l'heure d'arrivée audio sert de repli)
   when=EXT.offAcquis?clamp((t-off)/1000,now-.25,now+.05):clamp(now-(perf-t)/1000,now-.25,now+.05);
 }else when=now;
 // la conversion n'est fiable qu'une fois la correspondance acquise : l'historique de tempo et la phase attendent ce moment
 const pret=!hasT||!!EXT.offAcquis;
 // instant de référence du tempo : horodatage du pilote (monotone) quand il existe, sinon heure d'arrivée audio
 const at=hasT?t/1000:when;
  if(EXT.tsMode!==hasT){EXT.tsMode=hasT;EXT.per=[];EXT.horsPer=0;EXT.err=[];EXT.lastAt=0;EXT.bpmSet=0;EXT.bpmE=0;EXT.anc=0;EXT.trans=0;EXT.transN=0;EXT.bpmB=0;}
 // plus d'une seconde sans impulsion (station arrêtée sans FC, câble) : on repart de l'historique, sans arrêter la lecture
  if(EXT.lastAt&&at-EXT.lastAt>1){EXT.per=[];EXT.horsPer=0;EXT.err=[];EXT.lastAt=0;EXT.bpmSet=0;EXT.bpmE=0;EXT.anc=0;EXT.trans=0;EXT.transN=0;EXT.bpmB=0;}
 let pas=1;                                              // impulsions attendues depuis la précédente (2+ si une a été manquée)
 if(pret){
  // intervalle : doublons/rafales (<2 ms) et valeurs à plus de 30 % de la médiane écartés. Un intervalle de 2×, 3× ou 4× la
  // médiane signale une impulsion PERDUE : on avance d'autant le compteur de phase (sinon la cible de phase restait une
  // impulsion en retard, d'où ~20 ms d'écart permanent après chaque perte).
  if(EXT.lastAt){const d=at-EXT.lastAt,med=EXT.per.length>=3?extMed(EXT.per):0;
   if(d>=.002&&d<.5){
    if(med&&d>med*1.5){const m=Math.round(d/med);if(m>=2&&m<=4&&Math.abs(d-med*m)<=med*.3)pas=m;}
    if(!med||Math.abs(d-med)<=med*.3){EXT.per.push(d);if(EXT.per.length>24)EXT.per.shift();EXT.horsPer=0;}
    // [SYNCHRO · CHANGEMENT DE TEMPO] 8 intervalles cohérents mais hors de l'ancienne
    // médiane : ce n'est pas une impulsion perdue, c'est un nouveau tempo → on repart
    // de l'historique. Sans cela, un saut de plus de 30 % restait bloqué sur l'ancien BPM.
    else if(++EXT.horsPer>=4){EXT.per=[];EXT.anc=0;EXT.trans=0;EXT.transN=0;EXT.horsPer=0;if(EXT.bpmSet){EXT.bpmE=EXT.bpmB=S.bpm;}}}}
  EXT.lastAt=at;
  // tempo : moyenne des 24 derniers intervalles filtrés, arrondie à 0,05 BPM. Le bruit de gigue du pilote (±3 ms) ne doit pas
  // devenir un changement de tempo : on lisse (0,04 par impulsion). Un écart franc (>1,6 BPM) ouvre un suivi rapide (0,65 par
  // impulsion) qui saute d'abord la moitié de l'écart, jusqu'au retour à moins de 0,10 BPM : rapide à rattraper, calme ensuite.
  if(EXT.per.length>=24){const avg=EXT.per.reduce((a,b)=>a+b,0)/EXT.per.length,b=clamp(Math.round(60/(avg*24)*20)/20,20,420);
   if(!EXT.bpmSet)EXT.bpmE=b;
   else{const bAv=EXT.bpmB?EXT.bpmB+(b-EXT.bpmB)*.25:b;EXT.bpmB=bAv;
    if(EXT.trans){EXT.bpmE+=(bAv-EXT.bpmE)*.65;if(Math.abs(bAv-EXT.bpmE)<.1){if(++EXT.transN>=2)EXT.trans=0;}else EXT.transN=0;}
    else{EXT.bpmE+=(b-EXT.bpmE)*.04;if(Math.abs(b-S.bpm)>1.6){EXT.trans=1;EXT.transN=0;EXT.bpmE+=(bAv-EXT.bpmE)*.45;}}}
   const nb=clamp(Math.round(EXT.bpmE*20)/20,20,420);
   if(!EXT.bpmSet||Math.abs(nb-S.bpm)>.08){EXT.bpmSet=1;if(Math.abs(nb-S.bpm)>.0001)verrouBpm(nb);}}
 }
 if(EXT.wait){EXT.wait=0;extRun(when);EXT.n=1;return;}
 if(!playing)return;
 const n=EXT.n;EXT.n+=pas;
 if(n%6)return;
 if(!pret){EXT.anc=0;return;}
 // La phase est comptée en doubles croches (base16), pas en temps : un décalage
 // en millisecondes se convertit donc par la durée d'une double croche.
 const decB=EXT.decalageMs/1000/base16();
 const kk=master.tick+(when-master.next)/base16(),tgt=EXT.p0+n/6+decB,d=kk-tgt;
 // première mesure fiable : on prend la phase telle quelle (la correspondance des horloges vient d'être acquise)
 if(!EXT.anc){EXT.anc=1;EXT.p0=Math.round(kk-decB)-n/6;EXT.err=[];return;}
 // plus d'un quart de temps d'écart (d est en doubles croches) : impulsion manquée ou transport décalé → on ré-ancre, on ne saute pas
 if(Math.abs(d)>1){EXT.p0=Math.round(kk-decB)-n/6;EXT.err=[];return;}
 // erreur en secondes, moyenne des 3 dernières mesures, zone morte 1,5 ms, correction bornée à ±1,5 ms par correction
 EXT.err.push(d*base16());if(EXT.err.length>3)EXT.err.shift();
 const e=EXT.err.reduce((a,b)=>a+b,0)/EXT.err.length;
 if(Math.abs(e)<=.0015)return;
 djShiftTransport(clamp(e*.5,-.0015,.0015));
}

// ============================ [LINK · PHASE AUDIBLE] ============================
// beat() donne la position de RENDU (ctx.currentTime). Ce que le haut-parleur joue à
// l'instant performance.now() est plus ancien : de la latence de sortie de CET iPad, et
// d'un retard de quantification de ctx.currentTime (rafraîchi par blocs, en moyenne un
// demi-bloc). Deux iPad aux tampons ou aux sorties différents jouent donc décalés même
// si leurs beat() sont égaux. beatAudible(tPerf) donne la position que l'on ENTEND
// réellement à tPerf ; beat() reste inchangé pour ses autres usages.
const SORTIE_AUDIBLE = { ctx: null, brut: [], temps: [], i: 0, off: 0, raw: 0, acquis: false, hors: 0, sauts: 0, mode: '', latence: null, trace: '' };

// [PROFIL AUDIO] Variante par génération d'iOS, renseignée par ui-base (UI.audioProfil).
// ios17 : ctx.outputLatency non fiable/absent et getOutputTimestamp ignoré (repli natif + filtre).
// ios18 : chemin standard (getOutputTimestamp vérifié, outputLatency s'il existe).
// '' : aucun profil (navigateur non iOS ou détection pas encore faite) = comportement d'origine.
function profilVarianteAudio() {
  try { return (typeof UI !== 'undefined' && UI && UI.audioProfil && UI.audioProfil.variante) || ''; } catch (e) { return ''; }
}

function latenceAudio() {
  let base = 0, systeme = 0, natif = 0, tamponNatif = 0;
  const variante = profilVarianteAudio();
  if (ctx) {
    if (Number.isFinite(ctx.baseLatency) && ctx.baseLatency > 0) base = ctx.baseLatency;
    if (variante !== 'ios17' && Number.isFinite(ctx.outputLatency) && ctx.outputLatency > 0) systeme = ctx.outputLatency;
  }
  try {
    if (typeof UI !== 'undefined' && UI) {
      if (UI.tamponInfo) {
        if (Number.isFinite(+UI.tamponInfo.latenceSortieMs) && +UI.tamponInfo.latenceSortieMs > 0) natif = +UI.tamponInfo.latenceSortieMs / 1000;
        if (Number.isFinite(+UI.tamponInfo.obtenu) && +UI.tamponInfo.obtenu > 0) tamponNatif = +UI.tamponInfo.obtenu / 1000;
      }
      if (!(systeme > 0) && natif > 0) systeme = natif;
      if (!(systeme > 0) && typeof UI.latenceSortie === 'function') {
        const v = +UI.latenceSortie();
        if (v > 0) systeme = v;
      }
      // iOS 17 n'expose pas ctx.baseLatency : le tampon accordé par le natif le remplace.
      if (!(base > 0) && tamponNatif > 0) base = tamponNatif;
    }
  } catch (e) { /* rien */ }
  return { base, systeme, natif, total: Math.max(0, Math.min(0.5, base + systeme)) };
}

// Estimation continue de performance.now() ↔ currentTime, comme le minimum glissant
// d'extPulse : perf − currentTime×1000 est minimal juste après une mise à jour du bloc
// (la quantification est alors nulle). Le minimum des 32 derniers échantillons donne le
// décalage des deux horloges ; il se réajuste seul si le contexte ou son rythme change.
function positionAudible(tPerf) {
  if (!ctx) return null;
  const p = performance.now(), c = ctx.currentTime;
  // Nouveau contexte ou sortie de pause : l'horloge audio a pu sauter, on refait le
  // minimum glissant au lieu de garder un offset d'avant la coupure.
  if (SORTIE_AUDIBLE.ctx !== ctx || (ctx.state !== undefined && ctx.state !== SORTIE_AUDIBLE.etat)) {
    SORTIE_AUDIBLE.ctx = ctx; SORTIE_AUDIBLE.etat = ctx.state; SORTIE_AUDIBLE.brut = []; SORTIE_AUDIBLE.temps = []; SORTIE_AUDIBLE.i = 0; SORTIE_AUDIBLE.off = 0; SORTIE_AUDIBLE.raw = 0; SORTIE_AUDIBLE.acquis = false; SORTIE_AUDIBLE.hors = 0; SORTIE_AUDIBLE.sauts = 0; SORTIE_AUDIBLE.trace = '';
  }
  const raw = p - c * 1000;
  SORTIE_AUDIBLE.raw = raw;
  const off = majOffsetPerfCtx(SORTIE_AUDIBLE, raw, 1, 0, seuilSautOffset(), p, 2000);
  const rendu = (p - off) / 1000;
  const lat = latenceAudio();
  const variante = profilVarianteAudio();
  let cAudible = null, mode = 'filtre';

  // getOutputTimestamp() donne directement l'instant de RENDU dont le son sort
  // maintenant. Safari a déjà annoncé des valeurs qui donnent en fait la position de
  // rendu, sans la latence (bug WebKit). On ne le croit que si le retard qu'il annonce
  // est cohérent avec la latence audio connue : sinon on garde le filtre + latence.
  if (variante !== 'ios17' && typeof ctx.getOutputTimestamp === 'function') {
    let ts = null;
    try { ts = ctx.getOutputTimestamp(); } catch (e) { /* API absente ou en échec : repli */ }
    if (ts && Number.isFinite(ts.contextTime) && Number.isFinite(ts.performanceTime) && ts.performanceTime > 0 && ts.contextTime >= 0) {
      const cTs = ts.contextTime + (p - ts.performanceTime) / 1000;
      const latMes = rendu - cTs;
      let fiable = latMes >= -0.005 && latMes <= 0.5;
      if (fiable && lat.total > 0.004) {
        // tolérance large : selon les versions, getOutputTimestamp peut couvrir
        // baseLatency + outputLatency ou seulement la sortie matérielle.
        // Un minimum strictement positif écarte le bug Safari où il donne le rendu
        // (retard mesuré nul) au lieu de la sortie.
        const mini = Math.max(0.001, lat.total * 0.25);
        const maxi = Math.min(0.5, lat.total + 0.03);
        fiable = latMes >= mini && latMes <= maxi;
      }
      if (fiable) { cAudible = ts.contextTime + (tPerf - ts.performanceTime) / 1000; mode = 'sortie'; }
    }
  }
  if (cAudible == null) cAudible = (tPerf - off) / 1000 - lat.total;
  SORTIE_AUDIBLE.mode = mode; SORTIE_AUDIBLE.latence = lat;

  // Un journal par changement de mode ou de latence : de quoi diagnostiquer sur iPad
  // sans instrumenter à la main (RÉGLAGES › DÉVELOPPEUR, ou TB.transport.audioTiming()).
  const trace = mode + '/' + Math.round(lat.base * 1e4) + '/' + Math.round(lat.systeme * 1e4) + '/' + Math.round(lat.total * 1e4) + '/' + variante;
  if (trace !== SORTIE_AUDIBLE.trace) {
    SORTIE_AUDIBLE.trace = trace;
    try {
      if (typeof DEV !== 'undefined' && DEV && typeof DEV.note === 'function') DEV.note('son', 'LINK position audible : ' + (mode === 'sortie' ? 'getOutputTimestamp' : 'filtre horloge + latence de sortie'), {
        mode, userAgent: (typeof navigator !== 'undefined' && navigator.userAgent) || '', frequence: ctx.sampleRate,
        baseLatencyMs: +(lat.base * 1000).toFixed(2), outputLatencyMs: +(lat.systeme * 1000).toFixed(2),
        nativeLatencyMs: +(lat.natif * 1000).toFixed(2), latenceRetenueMs: +(lat.total * 1000).toFixed(2), offsetPerfCtxMs: +SORTIE_AUDIBLE.off.toFixed(2),
        profil: variante
      });
    } catch (e) { /* journal facultatif */ }
  }
  return cAudible;
}

function beatAudible(tPerf) {
  if (!playing || !ctx) return null;
  const t = Number.isFinite(tPerf) ? tPerf : performance.now();
  const c = positionAudible(t);
  if (c == null) return null;
  return (c - (master.next - master.tick * base16())) / (4 * base16());
}

// Diagnostic pour la campagne iPad : toutes les valeurs utiles d'un coup.
function audioTiming(tPerf) {
  const t = Number.isFinite(tPerf) ? tPerf : performance.now();
  const c = positionAudible(t), lat = SORTIE_AUDIBLE.latence || { base: 0, systeme: 0, natif: 0, total: 0 };
  let ts = null;
  try { if (ctx && typeof ctx.getOutputTimestamp === 'function') ts = ctx.getOutputTimestamp(); } catch (e) { /* rien */ }
  return { mode: SORTIE_AUDIBLE.mode || '—', userAgent: (typeof navigator !== 'undefined' && navigator.userAgent) || '',
    sampleRate: ctx ? ctx.sampleRate : null, baseLatencyMs: +(lat.base * 1000).toFixed(2), outputLatencyMs: +(lat.systeme * 1000).toFixed(2),
    nativeLatencyMs: +(lat.natif * 1000).toFixed(2), latenceRetenueMs: +(lat.total * 1000).toFixed(2),
    offsetPerfCtxMs: +(SORTIE_AUDIBLE.off || 0).toFixed(2), rawOffsetMs: +(SORTIE_AUDIBLE.raw || 0).toFixed(2),
    getOutputTimestamp: ts, positionAudible: c,
    profil: profilVarianteAudio() };
}

// [DIAGNOSTIC MIDI] état interne du suiveur EXT et des correspondances perf ↔ currentTime.
// La sonde ne montrait ni EXT.off, ni l'ancrage, ni l'erreur de phase, ni le compteur d'impulsions.
function extDiag() {
  return {
    ext: { on: EXT.on, wait: EXT.wait, cont: EXT.cont, n: +(+EXT.n).toFixed(3), p0: EXT.p0, anc: EXT.anc,
      off: +(+EXT.off || 0).toFixed(2), rawOff: +(+EXT.rawOff || 0).toFixed(2), bpmE: EXT.bpmE, bpmB: EXT.bpmB,
      err: EXT.err ? EXT.err.slice() : [], decalageMs: EXT.decalageMs, decalageCible: EXT.decalageCible,
      per: EXT.per ? EXT.per.length : 0, horsPer: EXT.horsPer, offB: EXT.offB ? EXT.offB.length : 0,
      offAcquis: EXT.offAcquis ? 1 : 0, offHors: EXT.offHors | 0, offSauts: EXT.offSauts | 0 },
    master: { next: master.next, tick: master.tick },
    sortie: { off: +(+SORTIE_AUDIBLE.off || 0).toFixed(2), raw: +(+SORTIE_AUDIBLE.raw || 0).toFixed(2), mode: SORTIE_AUDIBLE.mode || '',
      brut: SORTIE_AUDIBLE.brut ? SORTIE_AUDIBLE.brut.length : 0, etat: SORTIE_AUDIBLE.etat || '',
      hors: SORTIE_AUDIBLE.hors | 0, sauts: SORTIE_AUDIBLE.sauts | 0 }
  };
}

// Ré-acquiert les correspondances perf ↔ currentTime sans attendre l'expiration du
// minimum glissant (32 mesures). Utilisé par le bouton DÉVELOPPEUR « RE-CALER » : après
// un saut de currentTime, le minimum restait pollué 40–80 ms (cf. iPad 6, iOS 17).
function resetAudioMapping() {
  SORTIE_AUDIBLE.brut = []; SORTIE_AUDIBLE.temps = []; SORTIE_AUDIBLE.i = 0; SORTIE_AUDIBLE.off = 0; SORTIE_AUDIBLE.raw = 0; SORTIE_AUDIBLE.acquis = false; SORTIE_AUDIBLE.hors = 0; SORTIE_AUDIBLE.sauts = 0; SORTIE_AUDIBLE.trace = '';
  EXT.offB = []; EXT.offI = 0; EXT.off = 0; EXT.rawOff = 0; EXT.offAcquis = 0; EXT.offHors = 0; EXT.offSauts = 0; EXT.anc = 0; EXT.err = [];
  return true;
}
