/* TAMBOUR·5 — moteur · Motif du style : les 8 pistes dans le genre de l'ambiance (four-on-the-floor, breakbeat, rolls trap…).
 * Morceau du moteur : assemblé avec les autres dans www/moteur/moteur.js par « node outils/assembler.js » (voir sources/moteur/LISEZMOI.md).
 */
/* ============================ [AMBIANCES] MOTIF DU STYLE ============================ */
// MOTIF DU STYLE écrit la séquence du genre de l'ambiance en cours (S.kit.amb) : les 4 batteries, la basse (T6),
// la texture (T7), la nappe (T8) et un bourdon (T5). Les sons ne changent pas : c'est l'autre moitié du preset.
// Une figure par ambiance, en chaînes de 16 pas (32 pour le drum & bass, deux mesures de breakbeat) :
//   « 9 » coup plein · « 8 » coup accentué · « 7 » 90 % · « 6 »/« 5 » 50 % · « 4 »/« 3 » 25 % · « 2 »/« 1 » 10 %
// Le chiffre 0 laisse le pas vide. Les rôles suivent les pistes : k kick, p percussion, s caisse claire, h hats ;
// b basse, bd degrés de la gamme pour la basse, d nappe, pd degrés de la nappe, v texture, vd degrés de la texture.
// La T5 (bourdon) et ses notes ne sont pas dans la table : une seule note tenue, la fondamentale, pour toutes les ambiances.
// Après le tirage, chaque pas reçoit un peu de hasard (accents, rahats, notes) : deux appuis ne donnent pas le même motif.
// « rolls » (trap, drum & bass) : rahats sur la seconde moitié de la mesure, la signature des hats de trap.
const AMBP={
 // ---- HIP-HOP ----
 lofi:       {k:'9000 0060 0090 0000',p:'0004 0000 0004 0000',s:'0000 9000 0000 9000',h:'8909 8909 8909 0909',
              b:'9000 0000 9000 0000',bd:[0,0,4,0],d:'9000 0000 9000 0000',pd:[0,4],v:'0000 0000 0009 0000',vd:[0,3]},
 boombap:    {k:'9000 0060 0090 0000',p:'0060 0060 0060 0060',s:'0000 9000 0000 9006',h:'8909 0909 8909 0909',
              b:'9000 0060 0090 0000',bd:[0,0,4,0],d:'9000 0000 9000 0000',pd:[0,5],v:'0000 0009 0000 0000',vd:[0,3]},
 trap:       {k:'9000 0009 0090 0000',p:'0006 0000 0006 0000',s:'0000 0000 9000 0000',h:'9999 9999 9999 9999',rolls:1,
              b:'9000 0000 9000 0000',bd:[0,0,5,3],bg:7.5,d:'9000 0000 0000 0000',pd:[0,0],v:'0000 0009 0000 0000',vd:[0,0]},
 // ---- CLUB / ÉLECTRO ----
 cyberpunk:  {k:'9000 9000 9000 9000',p:'0000 0009 0000 0009',s:'0000 9000 0000 9000',h:'9999 9999 9999 9999',
              b:'9090 9090 9090 9090',bd:[0,0,4,0],d:'9000 0000 9000 0000',pd:[0,4],v:'0000 9000 0000 0000',vd:[0,2]},
 techno:     {k:'9000 9000 9000 9000',p:'0006 0000 0006 0000',s:'0000 9000 0000 9000',h:'0090 0090 0090 0090',
              b:'0090 0090 0090 0090',bd:[0,0,0,0],d:'9000 0000 9000 0000',pd:[0,4],v:'0000 0060 0000 0000',vd:[0,3]},
 house:      {k:'9000 9000 9000 9000',p:'0006 0000 0006 0000',s:'0000 9000 0000 9000',h:'0090 0090 0090 0090',
              b:'0090 0090 0090 0090',bd:[0,0,4,0],d:'9000 0000 9000 0000',pd:[0,3],v:'0000 0000 0009 0000',vd:[0,4]},
 dnb:        {len:32,rolls:1,
              k:'9000 0000 0090 0000 9000 0060 0090 0000',p:'0000 0009 0000 0009 0000 0009 0000 0009',
              s:'0000 9000 0000 9000 0000 9000 0000 9060',h:'0909 0909 0909 0909 0909 0909 0909 0909',
              b:'9000 0000 0090 0000 9000 0060 0090 0000',bd:[0,0,0,0],bg:7.5,d:'9000 0000 0000 0000 0000 0000 0000 0000',pd:[0,0],
              v:'0000 0000 0000 9000 0000 0000 0000 0000',vd:[0,5]},
 // ---- ROCK ----
 rock:       {k:'9000 0090 9000 0000',p:'0000 0000 0000 0090',s:'0000 9000 0000 9000',h:'8909 8909 8909 8909',
              b:'9000 0000 9000 0000',bd:[0,0,4,0],d:'9000 0000 9000 0000',pd:[0,5],v:'0000 0000 0009 0000',vd:[0,2]},
 // ---- ATMOSPHÈRE ----
 organique:  {k:'9000 0090 0000 0000',p:'0009 0000 0900 0000',s:'0000 0009 0000 0000',h:'0009 0000 0009 0000',
              b:'9000 0000 0000 0000',bd:[0],bg:15,d:'9000 0000 0000 0000',pd:[0],v:'0000 0000 0009 0000',vd:[0,4]},
 cinematique:{k:'9000 0000 0000 0000',p:'0000 0000 9000 0000',s:'0000 0000 0000 9000',h:'0000 0000 0009 0000',
              b:'9000 0000 0000 0000',bd:[0],bg:15,d:'9000 0000 0000 0000',pd:[0],v:'0000 0000 9000 0000',vd:[0]},
 retro8bit:  {k:'9000 9000 9000 9000',p:'0000 0009 0000 0009',s:'0000 9000 0000 9000',h:'9999 9999 9999 9999',
              b:'9090 9090 9090 9090',bd:[0,4,7,4],d:'9000 0000 9000 0000',pd:[0,4],v:'0000 0060 0000 0000',vd:[0,4]}};
// chiffre (0..9) → probabilité du pas (PROBS : 0 = 100 %, 1 = 90 %, 2 = 50 %, 3 = 25 %, 4 = 10 %)
const AMBPR=[4,4,4,3,3,2,2,1,0,0];
// écrit une figure sur une piste : o.mel = piste de notes (deg, gt), sinon batterie (rolls = rahats)
function ambPut(v,str,o){
 const T=S.pat.t[v],src=String(str||'0').replace(/[^0-9]/g,''),L=o.len;
 T.s=Array.from({length:64},newStep);T.len=L;T.div=0;T.mul=0;T.mode=0;
 const nt=k=>{const sc=o.sc;return sc[((k%sc.length)+sc.length)%sc.length]+12*Math.floor(k/sc.length);};
 let n=0;
 for(let j=0;j<L;j++){
  const d=+(src[j%src.length]||0);if(!d)continue;
  const st=T.s[j];st.on=1;st.pr=AMBPR[d]||0;
  st.acc=d===8||(j%4===0&&R()<.25)?1:0;
  if(o.mel){
   st.nt=nt(o.deg[n++%o.deg.length]);
   st.gt=R()<.18?Math.max(.25,o.gt*1.5):o.gt;   // une note sur cinq est tenue plus longtemps
  }else if(v===3){                                // hats : rahats (2 à 4 coups dans le pas)
   if(o.rolls&&j>=L/2&&R()<.38)st.rat=pick([2,3,4]);else if(o.rolls&&R()<.2)st.rat=pick([2,3]);
   else if(R()<.1)st.rat=2;
  }else if(R()<.08)st.acc=1;
 }
}
// [ANTI-RÉPÉTITION DES MOTIFS] la figure AMBP reste la signature du genre ; chaque appui en tire une variante :
// pas faibles retirés ou ajoutés, fantômes, fills de fin, notes de basse / texture / nappe déplacées dans la gamme,
// rahats variés. Six candidates sont produites et TB_REPETITION retient celle dont l'empreinte (empreinteMotif)
// est la plus éloignée des motifs récents du même genre : deux appuis successifs ne rejouent pas le même motif.
const NB_MOTIFS=6;
function ambVarieDrums(G,len){
 const bases=[G.k,G.p,G.s,G.h],pAdd=[0,.13,.055,.11],pDel=[0,.30,.14,.26];   // le kick ne reçoit pas de fantôme : sa grille est la signature du genre
 for(let v=0;v<4;v++){
  const T=S.pat.t[v],src=String(bases[v]||'').replace(/[^0-9]/g,''),rolls=v===3&&!!G.rolls;
  for(let j=0;j<len;j++){
   const d=+(src[j%src.length]||0),st=T.s[j];
   if(!d){
    if(R()<pAdd[v]&&!(v===0&&j%4===0)){   // fantôme : jamais un temps fort du kick (la signature du genre reste lisible)
     st.on=1;st.pr=pick(v===3?[2,2,3]:[3,3,4]);st.acc=0;st.rat=1;st.nt=0;st.gt=1;
    }
    continue;
   }
   if(d<=6&&R()<pDel[v]){st.on=0;continue;}   // pas faible retiré : la densité bouge d'un appui à l'autre
   st.on=1;st.pr=AMBPR[d]||0;st.acc=d===8||(j%4===0&&R()<.25)?1:0;st.nt=0;st.gt=1;st.rat=1;
   if(d<=7&&R()<.35)st.pr=clamp(st.pr+pick([-1,1]),0,4);   // probabilité du pas variable
  }
  if(v===3)for(let j=0;j<len;j++){
   const st=T.s[j];if(!st.on)continue;
   if(rolls&&j>=len/2&&R()<.34)st.rat=pick([2,3,4]);
   else if(rolls&&R()<.18)st.rat=pick([2,3]);
   else if(R()<.10)st.rat=2;
  }
 }
 // fill de fin : une fois sur deux environ, les 4 derniers pas d'une couche se remplissent
 if(R()<.42){
  const vf=pick([2,1,2,3]),Tf=S.pat.t[vf],depart=Math.max(0,len-4);
  for(let j=depart;j<len;j++){
   const st=Tf.s[j];
   if(!st.on&&R()<.55){st.on=1;st.pr=0;st.acc=j===len-1||R()<.3?1:0;st.rat=1;st.nt=0;st.gt=1;}
   else if(st.on&&R()<.35)st.acc=1;
  }
 }
}
// variante d'une couche mélodique (v : 5 = basse T6, 6 = texture T7, 7 = nappe T8)
function ambVarieMelodie(G,len,sc,v){
 const T=S.pat.t[v],src=String((v===5?G.b:v===6?G.v:G.d)||'').replace(/[^0-9]/g,'');
 const deg=(v===5?G.bd:v===6?G.vd:G.pd)||[0],gtBase=v===5?(G.bg==null?.55:G.bg):v===6?1.2:7.5;
 const nt=k=>sc[((k%sc.length)+sc.length)%sc.length]+12*Math.floor(k/sc.length);
 const fort=j=>j===0||j===Math.floor(len/2)||(v===5&&j%4===0);
 let n=0;
 for(let j=0;j<len;j++){
  const d=+(src[j%src.length]||0),st=T.s[j];
  if(!d){
   const pPass=v===5?.07:v===6?.12:.03;   // note de passage ajoutée sur un pas vide
   if(R()<pPass){const passe=deg[n%deg.length]+pick([-1,1,2]);st.on=1;st.nt=nt(passe);st.acc=0;st.pr=pick([2,3]);st.gt=Math.max(.25,gtBase*pick([.5,.75]));}
   continue;
  }
  const f=fort(j);
  if(d<=6&&!f&&R()<(v===7?.12:.22)){st.on=0;continue;}   // note faible retirée
  const base=deg[n++%deg.length];let q=base;
  const r=R();
  if(!f){                                // temps faibles : voisins de la gamme, parfois une octave
   if(r<.38)q=base;else if(r<.60)q=base+1;else if(r<.78)q=base-1;
   else if(r<.90)q=base+2;else q=base+pick([-2,3,sc.length]);
  }else if(r<.2)q=base+pick([1,-1]);     // temps forts : la note du genre, parfois ornée
  st.nt=nt(q);st.pr=AMBPR[d]||0;
  if(d<=6&&R()<.3)st.pr=clamp(st.pr+pick([-1,1]),0,4);
  st.acc=(v===5&&j%4===0&&R()<.3)||(f&&v!==5&&R()<.2)?1:0;
  const g=R();                           // durée : quelques notes tenues plus longtemps, d'autres plus courtes
  st.gt=g<.18?Math.max(.25,gtBase*1.5):g<.32?Math.max(.25,gtBase*.66):gtBase;
  if(v===7&&g<.10)st.gt=gtBase*pick([.5,2]);
  st.rat=1;
 }
}
// écrit une candidate complète (figures du genre + variations) dans S.pat.t
function ambPoser(G,len,sc){
 ambPut(0,G.k,{len});
 ambPut(1,G.p,{len});
 ambPut(2,G.s,{len});
 ambPut(3,G.h,{len,rolls:G.rolls});
 ambPut(4,'9000 0000 0000 0000',{len,mel:1,sc,deg:[0],gt:15});                       // T5 : bourdon tenu, fixe
 ambPut(5,G.b,{len,mel:1,sc,deg:G.bd,gt:G.bg==null?.55:G.bg});                        // T6 : basse (courte, ou 808 tenu)
 ambPut(6,G.v,{len,mel:1,sc,deg:G.vd,gt:1.2});                                       // T7 : texture
 ambPut(7,G.d,{len,mel:1,sc,deg:G.pd,gt:7.5});                                       // T8 : nappe
 ambVarieDrums(G,len);
 ambVarieMelodie(G,len,sc,5);ambVarieMelodie(G,len,sc,6);ambVarieMelodie(G,len,sc,7);
}
// MOTIF DU STYLE : id = une ambiance (vide = celle du kit, sinon une au hasard). Renvoie le genre écrit.
function ambientMotif(id){
 let gid=AMBP[id]?id:(AMBP[S.kit.amb]?S.kit.amb:'');
 if(!gid)gid=pick(Object.keys(AMBP));
 const G=AMBP[gid],len=G.len|0||16,sc=tonalScale()||SCALES[1];
 const rep=(typeof TB_REPETITION!=='undefined')?TB_REPETITION:null;
 const avecRep=!!(rep&&typeof rep.empreinteMotif==='function'&&typeof rep.distance==='function'&&typeof rep.retenir==='function');
 let meilleur=null,meilleure=-1;
 for(let k=0;k<(avecRep?NB_MOTIFS:1);k++){
  ambPoser(G,len,sc);
  if(!avecRep)break;
  const fp=rep.empreinteMotif(S.pat.t),d=rep.distance('motif',gid,fp);
  if(d>meilleure){meilleure=d;meilleur={fp,t:S.pat.t.map(T=>({s:clone(T.s),len:T.len,div:T.div,mul:T.mul,mode:T.mode}))};}
  if(d===Infinity)break;                 // premier motif du genre : le premier candidat suffit
 }
 if(meilleur){
  for(let i=0;i<NV;i++){const T=S.pat.t[i],m=meilleur.t[i];T.s=m.s;T.len=m.len;T.div=m.div;T.mul=m.mul;T.mode=m.mode;}
  if(avecRep){try{rep.retenir('motif',gid,meilleur.fp);}catch(e){if(globalThis.journal&&journal.avertir)journal.avertir('motif',e);}}
 }
 S.kit.amb=gid;                      // le genre retenu : le tempo, le shuffle et le groove global restent ceux de l'ambiance
 for(let i=0;i<NV;i++)resyncTrack(i);
 emit({type:'motif',v:-1});return gid;}
