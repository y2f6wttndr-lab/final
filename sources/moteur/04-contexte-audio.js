/* TAMBOUR·5 — moteur · Contexte audio : worklet, graphe (tranches, bus, BBD, réverb, master), application des réglages, init.
 * Morceau du moteur : assemblé avec les autres dans www/moteur/moteur.js par « node outils/assembler.js » (voir sources/moteur/LISEZMOI.md).
 */
/* ============================ CONTEXTE AUDIO ============================ */
let ctx=null,G=null,SR=48000,LIVE=null,O=null,wkReady=new WeakMap();
const nodes=Array(NV).fill(null);
// le module est fabriqué à partir du texte de la fonction : blob (https, localhost) puis data: (fichier ouvert en local, file://)
let WKSRC=null,WKURL=null;
function wkSrc(){if(WKSRC)return WKSRC;const a=typeof TB_MODULES_DSP=='function'?TB_MODULES_DSP():'{}';const b=typeof TB_INSTRUMENTS_DSP=='function'?TB_INSTRUMENTS_DSP():'{}';WKSRC='('+TB_SYNTH_WORKLET.toString()+')('+((a!='{}'||b!='{}')?'Object.assign('+a+','+b+')':'null')+');';return WKSRC;}
async function loadWorklet(c){if(wkReady.get(c))return;
 if(typeof self!=='undefined'&&self.TB_WORKLET_TEXT){try{const b=URL.createObjectURL(new Blob([self.TB_WORKLET_TEXT],{type:'application/javascript'}));await c.audioWorklet.addModule(b);URL.revokeObjectURL(b);wkReady.set(c,1);return;}catch(e){try{await c.audioWorklet.addModule('data:application/javascript;charset=utf-8,'+encodeURIComponent(self.TB_WORKLET_TEXT));wkReady.set(c,1);return;}catch (e) { if (globalThis.journal && globalThis.journal.grave) globalThis.journal.grave('moteur-04-contexte-audio', e); }}}
 if(!c.__tbNouveau){c.__tbNouveau=1;try{await c.audioWorklet.addModule('moteur/engine/worklet.js');wkReady.set(c,1);return;}catch (e) { if (globalThis.journal && globalThis.journal.grave) globalThis.journal.grave('moteur-04-contexte-audio', e); }}if(!c.audioWorklet)throw new Error('AudioWorklet indisponible (navigateur trop ancien ou page non sécurisée)');
 // [interface] le module est préparé une seule fois (les aperçus du son en créent un contexte à chaque fois)
 const src=wkSrc();let err=null;
 if(!WKURL)WKURL=URL.createObjectURL(new Blob([src],{type:'application/javascript'}));
 try{await c.audioWorklet.addModule(WKURL);wkReady.set(c,1);}catch(e){err=e;}
 if(!wkReady.get(c)){try{await c.audioWorklet.addModule('data:application/javascript;charset=utf-8,'+encodeURIComponent(src));wkReady.set(c,1);}catch(e){err=e;}}
 // [interface] dernier recours : le même module en fichier (pages hébergées dont la politique de sécurité refuse blob: et data:)
 if(!wkReady.get(c)){const f=(typeof self!='undefined'&&self.TB_WORKLET_URL)||'moteur/tb-synth-module.js';try{await c.audioWorklet.addModule(f);wkReady.set(c,1);}catch(e){throw new Error('Chargement du moteur temps réel impossible : '+(err&&err.message)+' / '+e.message);}}}
// [stabilité] un réglage identique n'est pas renvoyé : chaque envoi modifie la file d'automation que lit le fil audio
function sp(p,v,tc){tc=tc||.012;if(p._tv===v&&p._tc===tc)return;p._tv=v;p._tc=tc;const t=ctx.currentTime;try{if(p.cancelAndHoldAtTime)p.cancelAndHoldAtTime(t);else{const x=p.value;p.cancelScheduledValues(t);p.setValueAtTime(x,t);}}catch (e) { if (globalThis.journal && globalThis.journal.grave) globalThis.journal.grave('moteur-04-contexte-audio', e); }p.setTargetAtTime(v,t,tc);}
// [MODULE DJ] interrupteur lu au démarrage de l'app (RÉGLAGES › AUDIO › MODULE DJ) : NON = TAMBOUR seul, sans platines, effets DJ,
// entrée vinyle, Mixfader ni session iOS « enregistrement + lecture » ; sert aussi à vérifier d'où viennent les craquements
// [MODE DJ] remis en service : la clé v3 repart sur OUI et ignore les anciens « non » restés sur l'appareil.
// Un nouveau choix NON fait dans RÉGLAGES › AUDIO › MODULE DJ est ensuite respecté normalement.
const DJK='tambour5.dj.v3',DJ_ON=(()=>{try{return STORE.lireTexte(DJK)!=='non';}catch(e){return true;}})();
function setDjOn(b){try{STORE.ecrireTexte(DJK,b?'oui':'non');}catch (e) { if (globalThis.journal && globalThis.journal.grave) globalThis.journal.grave('moteur-04-contexte-audio', e); }}
function buildGraph(c){
 const TA=typeof TB_AUDIO!=='undefined'?TB_AUDIO:null;
 if(!TA||!TA.Moteur||!TA.plan) throw new Error('moteur-audio indisponible');
 const horsLigne=typeof OfflineAudioContext!=='undefined'&&c instanceof OfflineAudioContext;
 const moteur=new TA.Moteur(c,{qualite:horsLigne?'haute':QN[QUAL]});
 const plan=DJ_ON&&typeof TA.plan.avecDJ==='function'?TA.plan.avecDJ():TA.plan.standard();
 const MORTS=/^(s[1-8]|dj\.(fx|tfx|d1|d2|decks))$/,mort=(x)=>MORTS.test(x.replace(/\.(out|fx|entree)$/,''));
 plan.noeuds=plan.noeuds.filter(n=>!MORTS.test(n.id));plan.liens=plan.liens.filter(l=>!l.some(mort));
 moteur.monter(plan);
 const inst=(id)=>moteur.noeud(id);
 const port=(n)=>({port:{postMessage:(m)=>{try{if(n.envoyer)n.envoyer(m);else if(m&&m.k&&n.regler)n.regler(m.k,m.v);}catch (e) { if (globalThis.journal && globalThis.journal.grave) globalThis.journal.grave('moteur-04-contexte-audio', e); }}},envoyer:(m)=>n.envoyer&&n.envoyer(m),regler:(k,v)=>n.regler&&n.regler(k,v)});
 // [DÉMASQUAGE] pan / dry / wet : la tranche du moteur les expose pour que dmqPose puisse insérer ses cloches
 // entre le panoramique de la piste et ses sorties directe (dry = out) et mouillée (wet = fx).
 const V=Array.from({length:NV},(_,i)=>{const t=inst('t'+(i+1));return{inp:t.entree,ins:port(t),scp:t.sorties.vu,cur:[],fxs:'',pan:t.pan,dry:t.sorties.out,wet:t.sorties.fx};});
 const an=inst('master.vu').sorties.out, somme=inst('somme').entree;
 const djfxIn=c.createGain();djfxIn.connect(inst('fx.jeu').entree);
 // [DJ] avec le plan DJ, les platines arrivent sur dj.djb et TAMBOUR passe par dj.tam : le crossfader peut alors couper TAMBOUR
 let djb=somme,tam=null;try{const n=inst('dj.djb');if(n&&n.entree)djb=n.entree;tam=inst('dj.tam');}catch (e) { if (globalThis.journal && globalThis.journal.grave) globalThis.journal.grave('moteur-04-contexte-audio', e); }
 return {c,moteur,V,an,sum:somme,djb,djfxIn,pfx:port(inst('fx.jeu')),mst:port(inst('master.mst')),djfx:port(inst('fx.jeu')),tam,last:Array.from({length:NV},()=>({}))};
}
function use(g){G=g;ctx=g.c;SR=ctx.sampleRate;}
// [DÉVELOPPEUR] notes parties en retard (heure prévue déjà passée quand elles arrivent au moteur) : lu par RÉGLAGES › DÉVELOPPEUR
const DEVST={late:0,ev:0,froid:0,froidMs:0};function devLate(t){if(!ctx||O||t==null)return;DEVST.ev++;if(t<ctx.currentTime-.002)DEVST.late++;}
// [stabilité] pendant un geste, applyParams est appelé à chaque mouvement du doigt : on regroupe (au plus une fois toutes les 16 ms)
let apT=0;function applyParamsSoon(){if(!O)batToucher();if(O||!G||G!==LIVE){applyParams();return;}if(apT)return;apT=setTimeout(()=>{apT=0;applyParams();},16);}
function applyParams(){
 if(!O)batToucher();
 if(!G||!G.moteur)return;const m=G.moteur,K=S.kit;
 K.v.forEach((kv,i)=>{const t=m.noeud('t'+(i+1));if(!t)return;const mix=kv.type==='drum'?{drive:kv.p.drive||0,send:kv.p.send||0,level:kv.p.level==null?.8:kv.p.level}:kv.mix||{drive:0,send:0,level:.7};
   t.regler({drive:mix.drive==null?0:mix.drive,send:mix.send==null?0:mix.send,level:mix.level==null?.7:mix.level,fcurve:S.fcurve==null?0:S.fcurve,pan:kv.p&&kv.p.pan||0,cutoff:20000,filtre:kv.filt||0,pfx:K.pfxs&&K.pfxs[i]?1:0,bpm:S.bpm});
  if(kv.fx)t.regler('fx',kv.fx);});
 m.regler('bbd',Object.assign({},K.bbd||{},{bpm:S.bpm}));
 m.regler('reverb',K.rev||{});
 m.regler('retours',{gain:1,fx:K.pfxs&&K.pfxs[8]?1:0});
 m.regler('fx.jeu',K.pfxp||{});
 const ms=K.mst||{},r=1+(ms.amt||0)*11;
  // [MASTERING] v1 garde le make-up interne historique en plus du makeup explicite ;
  // v2 n’en a qu’un : le nœud makeup explicite ci-dessous. Le limiteur de sortie v2
  // reste à gain unitaire (le limiteur final est alors celui de tb-mst).
 const autoMakeup=kitAutoMakeup(K);
 m.regler('comp.master',{threshold:-(ms.thr||0)*40,ratio:r,makeup:Math.pow(10,(ms.thr||0)*40*(1-1/r)*.45/20),autoMakeup});
 m.regler('master.drive','drive',ms.drive||0);
 m.regler('master.mst',Object.assign({on:1},K.mstr||{}));
 const mx=fixMixeur(K.mixeur);
 m.regler('mixeur',{tone:mx.tone,flt:mx.flt});
 m.regler('master.vol','gain',Math.pow(ms.vol==null?.78:ms.vol,2)*1.1);
 const bu=K.bus||{},br=1+(bu.amt||0)*7;
 for(const id of ['comp.batterie','comp.batterie.fx'])m.regler(id,{threshold:-(bu.thr||0)*36,ratio:br,makeup:Math.pow(10,(bu.thr||0)*36*(1-1/br)*.4/20),autoMakeup});
 m.regler('master.lim',{autoMakeup});
 postMst();postPfxCfg();G.last.forEach(l=>{for(const x in l)delete l[x]});applyCont(ctx.currentTime);
}
// [LATENCE] latencyHint est conservé pour les navigateurs qui l'honorent ; WebKit/iOS l'ignore (FIXME dans AudioContext.cpp).
// Le tampon réel est demandé au natif en échantillons (ST.bufferFrames : 0 = laisser iOS, 128/256/512) et relu via ioBufferDuration.
const LATK='tambour5.latence.v3',LATH={min:0,normale:'interactive',stable:'balanced',large:'playback'},LATD='stable';
function latPref(){try{const v=STORE.lireTexte(LATK);return v in LATH?v:LATD;}catch(e){return LATD;}}
function setLatPref(v){try{STORE.ecrireTexte(LATK,v);}catch (e) { if (globalThis.journal && globalThis.journal.grave) globalThis.journal.grave('moteur-04-contexte-audio', e); }}
// [ÉCO] mode léger pour les iPad qui crépitent (iPad mini, Air 2) : grand tampon, drive sans suréchantillonnage,
// réverbe de 1,6 s au plus, 4 voix par synthé au plus. Lu au démarrage du son (il faut relancer). Les rendus WAV restent en qualité pleine.
// [FRÉQUENCE] le graphe Web Audio tourne à 48 000 Hz FIXE sur tous les iPad (FREQ_GRAPHE) : WebKit rééchantillonne
// vers la sortie matérielle si elle est à 44 100 Hz (ou autre). ctx.sampleRate reste la fréquence réelle du graphe.
const FREQ_GRAPHE=48000;
// [QUALITÉ] trois niveaux, du plus léger au plus lourd : 0 BASSE (= ÉCO), 1 MOYENNE, 2 HAUTE. Lu au démarrage du son (il faut relancer).
const ECOK='tambour5.eco',QK='tambour5.qualite',QN=['basse','moyenne','haute'];
function qualPref(){try{const v=STORE.lireTexte(QK);const i=QN.indexOf(v);if(i>=0)return i;if(STORE.lireTexte(ECOK)==='1')return 0;}catch (e) { if (globalThis.journal && globalThis.journal.grave) globalThis.journal.grave('moteur-04-contexte-audio', e); }return 2;}
let QUAL=qualPref();let ECO=QUAL===0,MOY=QUAL===1;
function setQual(q){q=Math.max(0,Math.min(2,q|0));try{STORE.ecrireTexte(QK,QN[q]);}catch (e) { if (globalThis.journal && globalThis.journal.grave) globalThis.journal.grave('moteur-04-contexte-audio', e); }}// s'applique au prochain démarrage du son
function setEco(b){setQual(b?0:2);}
const AIR2K='tambour5.air2';let AIR2=(()=>{try{return STORE.lireTexte(AIR2K)==='1';}catch(e){return false;}})();
// [AIR 2] Première ouverture : l'Air 2 reçoit ÉCO (tampon playback) si rien n'a encore été choisi.
// Appelé avant tampon() et init(), car le tampon natif et le contexte lisent déjà ces préférences. Un choix
// valide, même égal aux anciennes valeurs par défaut, n'est jamais remplacé ; une préférence absente est complétée.
async function preparerDefautsAppareil(){
 const NP=typeof window!=='undefined'&&window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.TambourNatif;
 if(!NP||typeof NP.devInfo!=='function')return false;
 try{
  const d=await NP.devInfo(),m=String(d&&d.modele||'');
  if(m!=='iPad5,3'&&m!=='iPad5,4')return false;
  let change=false;AIR2=true;STORE.ecrireTexte(AIR2K,'1');
  const q=STORE.lireTexte(QK);
  // Une ancienne clé ECO (même « 0 ») est aussi un choix explicite : ne pas la convertir en BASSE.
  if((q==null||QN.indexOf(q)<0)&&STORE.lireTexte(ECOK)==null){STORE.ecrireTexte(QK,QN[0]);change=true;}
  const l=STORE.lireTexte(LATK);
  if(typeof l!=='string'||!Object.prototype.hasOwnProperty.call(LATH,l)){STORE.ecrireTexte(LATK,'large');change=true;}
  return change;
 }catch(e){if(globalThis.journal&&globalThis.journal.grave)globalThis.journal.grave('moteur-04-contexte-audio',e);return false;}
}
// charge : renderCapacity quand le navigateur la donne ; sinon la sonde tb-sonde (même mesure du temps de calcul
// que les retards). Le retard du fil principal reste à part dans LOAD.lag pour l'anticipation du séquenceur.
const LOAD={v:0,src:'',lag:0,sonde:{v:0,ok:false,hr:false,q:0,lm:0,retards:0}};
(function loadWatch(){let t=performance.now();setInterval(()=>{const n=performance.now(),lag=Math.max(0,n-t-250);t=n;LOAD.lag+= (lag-LOAD.lag)*(lag>LOAD.lag?.5:.15);
 if(!LOAD.rc){LOAD.v=Math.min(1,LOAD.lag/120);LOAD.src='interface';}},250);})();
function loadRC(c){try{if(c&&c.renderCapacity&&c.renderCapacity.start){c.renderCapacity.addEventListener('update',e=>{LOAD.rc=1;LOAD.v=Math.max(e.averageLoad||0,0);LOAD.src='audio';});c.renderCapacity.start({updateInterval:.5});}}catch (e) { if (globalThis.journal && globalThis.journal.grave) globalThis.journal.grave('moteur-04-contexte-audio', e); }}
// [SONDE · RÉGULATEUR] Bilan tb-sonde (une fois par seconde). La charge n'est retenue que si l'horloge est
// haute résolution (hr) et que le paquet contient plusieurs blocs (q>1) : sinon elle est incomplète. Elle ne
// remplace jamais renderCapacity quand celui-ci existe.
function loadSonde(m){
 if(!m||m.y!=='st')return;const S=LOAD.sonde;S.hr=!!m.hr;S.q=+m.q||0;S.lm=+m.lm||0;S.retards=+m.l100||0;
 S.ok=S.hr&&S.q>1&&typeof m.l==='number'&&m.l>=0;
 if(S.ok){S.v=Math.max(0,Math.min(1,m.l));if(!LOAD.rc){LOAD.v=S.v;LOAD.src='sonde';}}
}
// La sonde du régulateur tourne dès le démarrage, indépendamment de l'écran DÉVELOPPEUR. Celui-ci s'y abonne.
const SONDE={node:null,sink:null,last:null,abonnes:new Set()};
function sondeMoteur(c){
 if(SONDE.node)return true;
 try{
  const n=new AudioWorkletNode(c,'tb-sonde',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1]});
  const z=c.createGain();z.gain.value=0;n.connect(z);z.connect(c.destination);
  n.port.onmessage=(e)=>{const m=e.data;if(!m||m.y!=='st')return;SONDE.last=m;loadSonde(m);
   SONDE.abonnes.forEach(f=>{try{f(m);}catch(e){if(globalThis.journal&&globalThis.journal.grave)globalThis.journal.grave('moteur-04-contexte-audio',e);}});};
  SONDE.node=n;SONDE.sink=z;return true;
 }catch(e){if(globalThis.journal&&globalThis.journal.grave)globalThis.journal.grave('moteur-04-contexte-audio',e);return false;}
}
const sondeEcouter=(f)=>{SONDE.abonnes.add(f);return()=>SONDE.abonnes.delete(f);};
// [SESSION] le WebView iOS remet l'AVAudioSession en SoloAmbient au lancement (son coupé par le commutateur silencieux)
// et parfois après une reprise. On réaffirme « playback » avant chaque lecture ; jamais pendant une entrée micro/vinyle.
// [DVS · ENTRÉE USB] plus de DJ.usbOut ici : ce drapeau restait à 1 après un échec d'ouverture ou un retour en MORCEAU,
// et la session restait alors « enregistrement » (micro actif) sans que sessionLecture puisse la remettre en playback.
function sessionEnregistrement(){try{if(typeof FREDONNE!=='undefined'&&FREDONNE.actif)return true;}catch(e){/* module absent */}try{if(DJ_ON&&(DJ.natOn||DJ.stream||DJ.opening))return true;}catch(e){/* DJ absent */}return false;}
let sessionEnCours=null;
async function sessionLecture(){
 if(sessionEnregistrement())return false;
 if(sessionEnCours)return sessionEnCours;
 sessionEnCours=(async()=>{
  try{if(typeof navigator!=='undefined'&&navigator.audioSession&&'type' in navigator.audioSession)navigator.audioSession.type='playback';}catch(e){/* API absente */}
  try{const NP=typeof window!=='undefined'&&window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.TambourNatif;
   if(NP){if(typeof NP.sessionPlayback==='function')await NP.sessionPlayback();else if(typeof NP.djSession==='function')await NP.djSession({rec:false});}}catch(e){/* module natif absent */}
  return true;
 })();
 try{return await sessionEnCours;}finally{sessionEnCours=null;}
}
/* ============================ [ARRIÈRE-PLAN] VEILLE MÉDIA ============================ */
// [ARRIÈRE-PLAN · MÉDIA] Un graphe Web Audio relié directement à ctx.destination ne suffit pas à
// WKWebView pour être traité comme un lecteur média : dès que la page passe en arrière-plan,
// WebKit ralentit ses minuteurs (1 à 2 s) et peut mettre le processus en veille, même avec
// UIBackgroundModes=audio et navigator.audioSession.type='playback'. Un HTMLAudioElement qui joue
// réellement un WAV en boucle maintient la session et le processus actifs pendant la lecture.
// Le WAV contient un bruit PCM de ±1 LSB (≈ −90 dBFS) : inaudible, mais non nul, pour ne pas
// être écarté par WebKit comme un silence. Le chemin audio temps réel reste direct vers
// ctx.destination (pas de MediaStreamDestination : aucune latence ajoutée au jeu).
const VEILLE_AUDIO={el:null,url:null,refus:0,actif:false};
function wavVeilleAudio(){const sr=8000,n=sr,b=new ArrayBuffer(44+n*2),v=new DataView(b),m=(o,s)=>{for(let i=0;i<s.length;i++)v.setUint8(o+i,s.charCodeAt(i));};
 m(0,'RIFF');v.setUint32(4,36+n*2,true);m(8,'WAVE');m(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,sr,true);v.setUint32(28,sr*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);m(36,'data');v.setUint32(40,n*2,true);
 for(let i=0;i<n;i++){const x=((i*1103515245+12345)>>>16)%3-1;v.setInt16(44+i*2,x,true);}   // −1, 0 ou 1 LSB sur 16 bits
 return URL.createObjectURL(new Blob([b],{type:'audio/wav'}));}
function veilleAudio(){
 if(typeof document==='undefined'||typeof Audio==='undefined'||O)return null;
 try{
  let a=VEILLE_AUDIO.el;
  if(!a){a=document.createElement('audio');a.setAttribute('playsinline','');a.setAttribute('aria-hidden','true');a.preload='auto';a.loop=true;a.src=wavVeilleAudio();a.style.cssText='position:fixed;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none';VEILLE_AUDIO.url=a.src;VEILLE_AUDIO.el=a;(document.body||document.documentElement).appendChild(a);}
  if(a.paused){const p=a.play();if(p&&p.then)p.then(()=>{if(!VEILLE_AUDIO.actif){VEILLE_AUDIO.actif=true;try{if(typeof DEV!=='undefined'&&DEV.note)DEV.note('son','veille média : WAV en boucle lancé');}catch(e){/* rien */}}}).catch(()=>{VEILLE_AUDIO.refus++;});}
  return a;
 }catch(e){return null;}
}
// [DIAGNOSTIC] instantané de l'étiquette du journal : permet de savoir si le journal vient bien d'une build
// avec horloge AudioWorklet + veille média, et si l'élément média joue encore au moment du relevé.
function etatArrierePlan(){
 let h={actif:false,secours:false};
 try{
  if(typeof HORLOGE!=='undefined'&&HORLOGE&&HORLOGE.node)h={actif:true,secours:false,periodeMs:+(8*128000/ctx.sampleRate).toFixed(1)};
  else if(typeof timer!=='undefined'&&timer!=null)h={actif:true,secours:true,periodeMs:25};
 }catch(e){/* rien */}
 const a=VEILLE_AUDIO.el;
 return {version:1,horloge:h,veille:a?{paused:!!a.paused,currentTime:+a.currentTime.toFixed(2),loop:!!a.loop,actif:VEILLE_AUDIO.actif,refus:VEILLE_AUDIO.refus}:null,ctx:ctx?{etat:ctx.state,currentTime:+ctx.currentTime.toFixed(2)}:null};
}
async function init(){if(LIVE)return TB;
 // [QUALITÉ] la qualité se relit ICI (et plus seulement au chargement du moteur) : un choix enregistré juste avant le
 // démarrage s'applique à cette session, sans recharger la page. Les rendus hors ligne (render) n'appellent pas init() :
 // ils gardent la valeur du chargement, comme avant.
 QUAL=qualPref();ECO=QUAL===0;MOY=QUAL===1;
 await sessionLecture();
 // [FRÉQUENCE] 48 000 Hz fixe pour le graphe Web Audio sur tous les iPad : le tempo, les horloges, LINK et le MIDI Clock
 // partagent ainsi la même base de temps. La sortie matérielle peut différer (WebKit rééchantillonne).
 // Si Safari refuse la valeur, on retombe sur son choix par défaut ; ctx.sampleRate reste la valeur réellement obtenue.
 const AC=window.AudioContext||window.webkitAudioContext;let c;
 try{c=new AC(optionsContexte());}
 catch(e){try{c=new AC({sampleRate:FREQ_GRAPHE});}catch(e2){c=new AC();}}
 try{const f=frequenceSortieNative();if(typeof DEV!=='undefined'&&DEV.note)DEV.note('son','graphe '+Math.round(c.sampleRate)+' Hz (48 000 FIXE)'+(f?' · sortie matérielle '+Math.round(f)+' Hz'+(Math.round(f)===Math.round(c.sampleRate)?' · sans rééchantillonnage':' · rééchantillonnée par WebKit'):' · sortie matérielle inconnue'));}catch(e){/* rien */}
 loadRC(c);if(!GOV.t)GOV.t=setInterval(govTick,500);await loadWorklet(c);sondeMoteur(c);LIVE=buildGraph(c);use(LIVE);brancherHorlogeAudio(c);lfoSt.t=ctx.currentTime;syncKinds();for(let i=0;i<NV;i++)if(KIND[i]!='drum'&&!playerOf(i))mkNode(i);applyParams();actApply();
 for(const id in MODS)if(MODS[id].player&&MODS[id].player.init)try{MODS[id].player.init(API);}catch(e){console.warn(e);}
 dmqDemarre();   // [DÉMASQUAGE] EQ entre les pistes (28-demasquage.js), si le kit l'a allumée
 // [CINÉMATIQUE] ne PAS attendre ici la reprise du contexte : sans geste, resume() reste en attente (règle des
 // navigateurs) et bloquerait tout le démarrage. L'interface attend le son signature sur son écran d'accueil ;
 // le premier toucher relance le contexte (ui-base.js : attendreSon). Le graphe, lui, est déjà construit.
 if(ctx.state!='running')ctx.resume().then(()=>sessionLecture()).catch(()=>{});else sessionLecture();return TB;}
// [FRÉQUENCE] fréquence native réellement accordée par iOS, lue par le pont natif dans UI.tamponInfo avant init().
function frequenceSortieNative(){
 try{
  const i=typeof UI!=='undefined'&&UI.tamponInfo;
  const f=i?+i.frequence:0;
  return Number.isFinite(f)&&f>=8000&&f<=96000?f:0;
 }catch(e){return 0;}
}
// [FRÉQUENCE] options du contexte vivant : graphe à 48 000 Hz FIXE (identique sur tous les iPad), rééchantillonné par WebKit
// si la sortie matérielle diffère. latencyHint n'est qu'une indication (ignorée par WebKit) et sans effet sur le tampon natif.
function optionsContexte(){
 const lh=latPref();
 const co=ECO?{latencyHint:'playback'}:{latencyHint:LATH[lh]};
 co.sampleRate=FREQ_GRAPHE;
 return co;
}
function mkNode(i,events){const kv=S.kit.v[i];const TA=typeof TB_AUDIO!=='undefined'?TB_AUDIO:null;
 // [POLYPHONIE MAX] en direct : plafond qualité/régulateur + réglage de la piste ; hors ligne (WAV) : le seul réglage de la piste
 const mp=O?polyChoisi(i):polyPlafond(i),gp=O?0:polyGlobalPlafond();
 if(TA&&TA.creerSynthe){const s=TA.creerSynthe(ctx,{kind:kv.type,reglages:clone(kv.p),events:events||[],eco:ECO&&!O,maxPoly:mp,globalPoly:gp});
  s.sorties.out.connect(G.V[i].inp);s._kind=kv.type;s._nouveau=1;if(!O){nodes[i]=s;govPoser(i,s);if(!actOK(i))s.sommeil(true);}return s;}
 const n=new AudioWorkletNode(ctx,'tb-synth',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[2],processorOptions:{kind:kv.type,params:clone(kv.p),events:events||[],eco:ECO&&!O,maxPoly:mp,globalPoly:gp}});
 n.connect(G.V[i].inp);n._kind=kv.type;if(!O){nodes[i]=n;govPoser(i,n);if(!actOK(i))n.port.postMessage({y:'sleep',v:1});}return n;}
// [modules] un module « player » (échantillons) reçoit les messages des notes au lieu du worklet, aussi pendant un rendu hors ligne
function post(i,m){if(m&&m.t!=null)devLate(m.t);const pl=playerOf(i);if(pl){if(ctx)pl.msg(i,O&&m.t==null?Object.assign({},m,{t:0}):m,API);return;}if(O){if(m.t==null)m=Object.assign({},m,{t:0});O.ev[i].push(m);return;}const n=nodes[i];if(n){if(n._nouveau){if(m.y==='on')n.noteOn(m.n,m.v,m.t);else if(m.y==='off')n.noteOff(m.n,m.t);else if(m.y==='p')n.param(m.k,m.v);else if(m.y==='P')n.params(m.p);else if(m.y==='pb'||m.y==='mw'||m.y==='sus')n.ctl(m.y,m.v);else if(m.y==='all')n.toutesNotesOff(m.hard);else if(m.y==='sleep')n.sommeil(!!m.v);else n.envoyer(m);}else n.port.postMessage(m);}}
