/* One monotonic 0-1 progress range per job, from start to finish.
 * A job is a list of stages (decode, Focus, Upscale, worker start, fit, finish);
 * the fit stage is a list of segments found in the worker's progress stream
 * (search steps, each refinement pass, frames). Each stage and segment is
 * weighted by its expected share of the run time: measured defaults below,
 * then corrected by this browser's own finished runs (localStorage). Between
 * worker messages the bar advances at the measured rate, capped near the next
 * expected report, so it moves continuously and never goes backwards.
 * Display only: nothing here changes fitting work or output. See
 * docs/development/editor-and-progress.md. */
(function(root){
  'use strict';
  const STORE='job-progress-calibration-v1',KEEP=40;
  /* Measured on a 16-thread desktop (docs/development/editor-and-progress.md).
   * fit: ms per work unit (see units()); seg: fit segments in stream order as
   * [kind, share of fit time, last stream value, time curve k]. Curve k maps a
   * segment's reported fraction x to its time fraction ln(1+kx)/ln(1+k); k=0 is
   * linear, larger k means the early steps are slower. */
  const TRANSPARENT=[['S',.36,1,0],['R',.04,1,0],['S',.06,1,0],['R',.31,1,0],['R',.23,1,0]];
  // Maximum Detail Mixed fits triangles, ellipses and rectangles, then retypes.
  const mixed=(candidate,shares)=>[...shares.flatMap((share,i)=>candidate.map(([kind,part,end,k])=>[kind,share*part,kind==='S'?(i+end)/4:1,k])),['R',1-shares.reduce((n,v)=>n+v,0),1,0]];
  const DEFAULTS={
    'primeval:turbo:o':{fit:0.3,seg:[['S',.43,1,12],['R',.36,1,0],['R',.03,1,0],['R',.18,1,0]]},
    'primeval:turbo:a':{fit:0.3,seg:[['S',.40,1,4],['R',.48,1,0],['R',.03,1,0],['R',.09,1,0]]},
    'primeval:max:o':{fit:0.24,seg:[['S',.9,1,0],['R',.1,1,0]]},
    'primeval:max:a':{fit:0.69,seg:TRANSPARENT},
    'primeval:max-mixed:o':{fit:0.69,seg:mixed([['S',.88,1,1],['R',.12,1,0]],[.34,.37,.15])},
    'primeval:max-mixed:a':{fit:1.9,seg:mixed(TRANSPARENT,[.34,.37,.15])},
    splat:{fit:0.003,seg:[['S',1,1,0]]},
    gaussian:{fit:0.032,seg:[['S',1,1,.5]]},
    legacy:{fit:0.22,seg:[['S',1,1,1]]},
    pixel:{fit:20,seg:[['S',1,1,0]]},
    compression:{fit:0.05,seg:[['S',1,1,0]]},
    outline:{fit:0.05,seg:[['S',1,1,0]]},
    'animation:primeval':{fit:2500,seg:[['S',1,1,0]]},
    'animation:splat':{fit:1500,seg:[['S',1,1,0]]},
    'animation:pixel':{fit:20,seg:[['S',1,1,0]]},
  };
  /* Other stages, ms: fixed part plus a part per source megapixel. */
  const STAGE_MS={decode:[60,120],focus:[1800,300],upscale:[1500,115000],start:[250,150],finish:[150,250]};
  let calibration=null;
  function store(){
    if(calibration)return calibration;
    try{calibration=JSON.parse(root.localStorage?.getItem(STORE)||'{}')||{};}catch{calibration={};}
    return calibration;
  }
  function save(){try{root.localStorage?.setItem(STORE,JSON.stringify(calibration));}catch{/* storage unavailable */}}

  function signature(config){
    const method=config.fit_method;
    if(config.animation)return 'animation:'+(method||'primeval');
    if(config.mode==='outline')return 'outline';
    if(method==='primeval'){
      const shape=(config.allowed_shapes||[])[0],alpha=config.enable_png_mode?'a':'o';
      return 'primeval:'+(config.primeval_turbo?'turbo':shape==='mixed'?'max-mixed':'max')+':'+alpha+':'+(shape||'');
    }
    if(method==='splat'||method==='pixel'||method==='compression')return method;
    return (config.allowed_shapes||[]).includes('blurred_circle')?'gaussian':'legacy';
  }
  function curve(x,k){return k>0?Math.log1p(k*x)/Math.log1p(k):x;}
  const CURVES=[0,.5,1,2,4,8,16,32,64,128];
  /* Curve k that best matches the (x, time) samples of a finished segment. */
  function fitCurve(samples,start,stop){
    const span=stop-start;if(span<=0||samples.length<4)return 0;
    let best=0,error=Infinity;
    for(const k of CURVES){let e=0;for(const [x,t] of samples){const d=curve(x,k)-(t-start)/span;e+=d*d;}if(e<error){error=e;best=k;}}
    return best;
  }
  // Learned per full key (with shape family); defaults by mode, then engine.
  function defaults(key){const parts=key.split(':');return DEFAULTS[key]||DEFAULTS[parts.slice(0,3).join(':')]||DEFAULTS[parts[0]]||DEFAULTS.legacy;}

  /* Work units of the fit stage: requested counts times working pixels. */
  function units(config,info){
    const side=Math.max(1,info.width||0,info.height||0),scale=config.ai_upscale?2:1;
    const sourcePx=(info.width&&info.height?info.width*info.height:0)||Math.pow(Number(config.primeval_resolution||config.splat_resolution||512),2)*0.75;
    const work=detail=>{const s=Math.min(1,detail/(side*scale));return Math.max(1,sourcePx*scale*scale*s*s)/1e6;};
    const count=Number(config.num_primitives)||1000;
    if(config.animation)return Math.max(1,info.frames||1);
    switch(signature(config).split(':')[0]){
      case 'primeval':return count*work(Number(config.primeval_resolution)||512)*1000;
      case 'splat':return (Number(config.splat_iterations)||3000)*work(Number(config.splat_resolution)||512)*Math.sqrt(count/1000)*1000;
      case 'gaussian':return (Number(config.gaussian_iterations)||600)*count*work(Number(config.gaussian_resolution)||512)*10;
      case 'pixel':return sourcePx/1e6*10;
      default:return count*sourcePx/1e6*1000;
    }
  }

  /* Expected stages for a job. info: {width,height,focus,frames}. */
  function plan(config,info={}){
    const key=signature(config),learned=store()[key]||{},base=defaults(key);
    const mp=(info.width&&info.height?info.width*info.height:5e5)/1e6;
    const ms=(id,on=true)=>on?Math.max(1,((learned.stage?.[id]??1))*(STAGE_MS[id][0]+STAGE_MS[id][1]*mp)):0;
    const segments=(learned.seg&&learned.seg.length?learned.seg:base.seg).map(([kind,share,end,curve])=>({kind,share,end,curve}));
    const work=units(config,info),fit=Math.max(1,work*(learned.fit??base.fit));
    return {key,units:work,stages:[
      {id:'decode',ms:ms('decode')},
      {id:'focus',ms:ms('focus',!!info.focus)},
      {id:'start',ms:ms('start')},
      {id:'upscale',ms:ms('upscale',!!config.ai_upscale&&!config.animation)},
      {id:'fit',ms:fit,segments,grain:info.frames?1/info.frames:key==='pixel'?1:.02},
      {id:'finish',ms:ms('finish')},
    ]};
  }

  class Tracker{
    constructor(config,info,now){
      this.config=config;this.t0=now;this.shown=0;this.target=0;this.lastRead=now;this.done=false;this.end=null;
      this.replan(info);this.index=0;this.stages[0].start=now;
    }
    /* New size or frame count: re-estimate stages that have not finished. */
    replan(info,now=this.lastRead){
      this.info={...this.info,...info};const p=plan(this.config,this.info);this.key=p.key;this.units=p.units;
      if(!this.stages){this.stages=p.stages.map(s=>({...s,start:null,stop:null,q:0,qt:null,delta:0,samples:[]}));this.segs=[];this.anchor=[0,0];return;}
      for(const [i,s] of p.stages.entries()){const old=this.stages[i];if(old.stop===null&&i>=this.index){old.ms=s.ms;if(s.segments&&!this.segs.length)old.segments=s.segments;old.grain=s.grain;}}
      // Keep the bar where it is and spread the re-estimated rest over the rest.
      this.anchor=[this.target,this.sum(now).work];
    }
    /* Expected ms of all stages, and of the work done so far. */
    sum(now){
      let total=0,work=0;
      for(const [i,s] of this.stages.entries()){total+=s.ms;if(i<this.index)work+=s.ms;else if(i===this.index)work+=s.ms*this.local(s,now);}
      return {total,work};
    }
    stage(id){return this.stages.findIndex(s=>s.id===id);}
    current(){return this.done?null:this.stages[this.index].id;}
    /* Reported fraction of the fit stage (per-frame progress in animations). */
    fitted(){return this.stages[this.stage('fit')].q;}
    enter(id,now){
      const i=this.stage(id);if(i<=this.index)return this.stages[this.index];
      for(let j=this.index;j<i;j++){const s=this.stages[j];s.start??=now;s.stop=now;s.q=1;}
      this.index=i;const s=this.stages[i];s.start=now;return s;
    }
    /* A reported fraction of a stage (fit segments use fit()). */
    set(id,q,now){
      const s=this.enter(id,now);if(s.id!==id)return;
      q=Math.min(1,Math.max(s.q,q));if(q>s.q)s.delta=q-s.q;s.q=q;s.qt=now;
    }
    /* Worker progress stream for the fit stage: split into segments. */
    fit(msg,now){
      const s=this.enter('fit',now);if(s.id!=='fit')return;
      const refine=msg.refinementTotal>0,kind=refine?'R':'S';
      const value=refine?msg.refinementStep/msg.refinementTotal:(Number(msg.total)>0?Number(msg.step)/Number(msg.total):0);
      // Primeval marks its last search step "refine"; that is not a new segment.
      const tag=refine?'R'+msg.refinementTotal:'S'+(msg.phase==='refine'?'':msg.phase||'')+':'+msg.total;
      let seg=this.segs.at(-1);
      if(!seg||seg.tag!==tag||value<seg.value-1e-9){
        if(seg)seg.stop=now;
        const planned=s.segments[this.segs.length]||{kind,share:0,end:1,curve:1};
        // A later search segment (Mixed candidates) starts where the stream is.
        seg={tag,kind,value,v0:kind==='S'&&seg?value:0,start:seg?now:s.start,stop:null,share:planned.share,end:planned.end,curve:planned.curve,samples:[]};
        this.segs.push(seg);
      }
      seg.value=Math.max(seg.value,value);
      const span=Math.max(1e-9,seg.end-seg.v0),x=Math.min(1,Math.max(0,(seg.value-seg.v0)/span));
      const t=curve(x,seg.curve);
      if(!seg.samples.length||x-seg.samples.at(-1)[0]>=1/KEEP)seg.samples.push([x,now]);
      let q=0;for(const other of this.segs)if(other!==seg)q+=other.share;
      this.set('fit',q+seg.share*t,now);
      if(s.q>=.999)this.enter('finish',now);
    }
    /* Current fraction of the active stage, advancing between reports. */
    local(s,now){
      if(s.stop!==null)return 1;
      const elapsed=now-s.start;
      const x=elapsed/Math.max(1,s.ms*this.speed()),timed=x<.8?x:1-.2*Math.exp(-(x-.8)/.2);
      if(s.qt===null)return timed;
      // Advance at the measured rate, easing toward the next expected report
      // (one frame, or 2% of the stage) so a slow step slows the bar, not stops it.
      const room=Math.min(1,s.q+Math.max(s.delta,s.grain||.02))-s.q;
      if(room<=0)return s.q;
      // Nothing completed yet (first frame, single-step engines): go by time.
      const ahead=s.q===0?timed:s.q/Math.max(1,s.qt-s.start)*(now-s.qt);
      return s.q+room*(1-Math.exp(-ahead/room));
    }
    /* Measured time per expected ms of the finished stages (1 when unknown). */
    speed(){
      let actual=0,expected=0;
      for(const s of this.stages)if(s.stop!==null&&s.ms>1){actual+=s.stop-s.start;expected+=s.ms;}
      return (actual+2000)/(expected+2000);
    }
    read(now){
      if(this.done)return {fraction:1,remaining:0};
      // A stage with counters that runs far off its estimate is re-weighted by
      // its own measured rate; the bar keeps its place (re-anchored).
      const s=this.stages[this.index];
      if(s.qt!==null&&s.q>=.1&&s.q<1){const ms=(s.qt-s.start)/s.q;if(Math.abs(ms-s.ms)>.25*s.ms){s.ms=ms;this.anchor=[this.target,this.sum(now).work];}}
      const {total,work}=this.sum(now),[base,from]=this.anchor;
      this.target=Math.max(this.target,Math.min(.995,base+(1-base)*Math.max(0,work-from)/Math.max(1,total-from)));
      // Glide toward the target so a stage that ended early does not jump.
      const dt=Math.max(0,now-this.lastRead);this.lastRead=now;
      this.shown=Math.min(this.target,this.shown+Math.max((this.target-this.shown)*Math.min(1,dt/400),dt/600000));
      const elapsed=now-this.t0;
      let remaining=null;
      if(elapsed>3000&&this.shown>.02){
        // Rate so far, against the expected ms of the work done.
        const pace=(elapsed+3000)/(work+3000),estimate=now+Math.max(0,total-work)*pace;
        this.end=this.end===null?estimate:this.end+(estimate-this.end)*(1-Math.exp(-dt/4000));
        remaining=Math.max(0,this.end-now);
      }
      return {fraction:this.shown,remaining};
    }
    /* Completed run: learn stage times and segment shares for next time. */
    finish(now){
      if(this.done)return;this.enter('finish',now);const s=this.stages[this.index];s.stop=now;this.done=true;
      const fit=this.stages[this.stage('fit')];if(!fit.start||fit.stop===null)return;
      for(const seg of this.segs)seg.stop??=fit.stop;
      const fitMs=fit.stop-fit.start,key=this.key,all=store(),old=all[key]||{};
      const blend=(a,b)=>a===undefined?b:a*.5+b*.5,entry={...old,stage:{...old.stage}};
      if(fitMs>500){
        entry.fit=blend(old.fit,fitMs/Math.max(1e-9,this.units));
        const segs=this.segs.map(seg=>[seg.kind,Math.max(0,seg.stop-seg.start)/fitMs,seg.kind==='S'?seg.value:1,fitCurve(seg.samples,seg.start,seg.stop)]);
        const prev=old.seg,same=prev&&prev.length===segs.length&&prev.every((p,i)=>p[0]===segs[i][0]);
        entry.seg=same?segs.map((v,i)=>[v[0],blend(prev[i][1],v[1]),v[2],blend(prev[i][3],v[3])]):segs;
        const sum=entry.seg.reduce((n,v)=>n+v[1],0)||1;entry.seg=entry.seg.map(v=>[v[0],v[1]/sum,v[2],v[3]]);
      }
      // Stages that were passed over (no time spent) say nothing about their length.
      for(const t of this.stages)if(t.id!=='fit'&&t.ms>1&&t.stop!==null&&t.start!==null&&t.stop>t.start){
        const ratio=(t.stop-t.start)/(t.ms/((old.stage?.[t.id])??1));
        entry.stage[t.id]=Math.min(20,Math.max(.05,blend(old.stage?.[t.id],ratio)));
      }
      all[key]=entry;save();
    }
  }

  function create(config,info,now=performance.now()){return new Tracker(config,info||{},now);}
  /* Short localized duration such as "3 min" or "40 s". */
  function duration(ms,locale){
    const s=Math.max(1,Math.round(ms/1000));
    const [value,unit]=s>=5400?[Math.round(s/3600*10)/10,'hour']:s>=90?[Math.round(s/60),'minute']:[s<10?s:Math.round(s/5)*5,'second'];
    try{return new Intl.NumberFormat(locale,{style:'unit',unit,unitDisplay:'short'}).format(value);}catch{return value+' '+unit[0];}
  }
  const api={create,plan,signature,duration,DEFAULTS,STORE,reset(){calibration={};save();}};
  root.JobProgress=api;
  if(typeof module!=='undefined')module.exports=api;
})(typeof window==='undefined'?globalThis:window);
