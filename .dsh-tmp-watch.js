const id=53015862931;
const h={'User-Agent':'node'};
(async()=>{
 let last='';
 const t0=Date.now();
 while(Date.now()-t0<9*60*1000){
  const run=await (await fetch('https://api.github.com/repos/y2f6wttndr-lab/TAMBOUR-BATTERIE/actions/runs/'+id,{headers:h})).json();
  let line='run #'+run.run_number+' '+run.status+' '+(run.conclusion||'');
  if(run.status!=='completed'){
    const j=await (await fetch('https://api.github.com/repos/y2f6wttndr-lab/TAMBOUR-BATTERIE/actions/runs/'+id+'/jobs',{headers:h})).json();
    for(const x of j.jobs||[]) line+=' | '+x.name+': '+x.status+(x.conclusion?' '+x.conclusion:'');
  }
  if(line!==last){ console.log(new Date().toISOString().slice(11,19), line); last=line; }
  if(run.status==='completed'){
    const j=await (await fetch('https://api.github.com/repos/y2f6wttndr-lab/TAMBOUR-BATTERIE/actions/runs/'+id+'/jobs',{headers:h})).json();
    for(const x of j.jobs||[]){ console.log('JOB', x.name, '->', x.conclusion); for(const s of x.steps||[]) if(s.conclusion && !['success','skipped'].includes(s.conclusion)) console.log('   STEP', s.number, s.name, '->', s.conclusion); }
    console.log('URL', run.html_url);
    break;
  }
  await new Promise(r=>setTimeout(r,15000));
 }
})().catch(e=>{console.error(e);process.exit(1);});
