/* Whole-job progress (js/job-progress.js): replay measured worker streams and
 * check the bar never goes back, never jumps, never stalls and ends at 100%. */
const assert=require('node:assert');
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.has(k)?memory.get(k):null,setItem:(k,v)=>memory.set(k,String(v))};
const JobProgress=require('../../js/job-progress.js');

/* Measured streams (16 threads, 1080x540 source): time of each segment and how
 * the reported fraction advanced over that time, as (time, fraction) points. */
const LOG=[[0,0],[.14,.03],[.29,.05],[.44,.11],[.58,.23],[.72,.44],[.86,.71],[1,1]];
const LINEAR=[[0,0],[1,1]];
const CASES={
 'Turbo Mixed 2000 @1024':{config:{fit_method:'primeval',primeval_turbo:true,num_primitives:2000,primeval_resolution:1024,allowed_shapes:['mixed']},
  stream:[['S',104675,2000,LOG],['R',81931,8000],['R',6548,8],['R',48725,13]]},
 'Turbo Triangle 300 @512':{config:{fit_method:'primeval',primeval_turbo:true,num_primitives:300,primeval_resolution:512,allowed_shapes:['triangle']},
  stream:[['S',11204,300,[[0,0],[.11,.02],[.22,.05],[.36,.12],[.57,.28],[.79,.55],[1,1]]],['R',5332,1200],['R',724,8],['R',1142,13]]},
 'Turbo + Focus + Upscale':{config:{fit_method:'primeval',primeval_turbo:true,ai_upscale:true,num_primitives:1000,primeval_resolution:1024,allowed_shapes:['mixed']},focus:2400,upscale:[9000,32],
  stream:[['S',60000,1000,LOG],['R',45000,4000],['R',3000,8],['R',20000,13]]},
 'Maximum Detail Triangle 500 @512':{config:{fit_method:'primeval',num_primitives:500,primeval_resolution:512,allowed_shapes:['triangle']},
  stream:[['S',14567,500,LINEAR],['R',1583,160]]},
 'Maximum Detail transparent 300 @512':{config:{fit_method:'primeval',enable_png_mode:true,num_primitives:300,primeval_resolution:512,allowed_shapes:['triangle']},
  stream:[['S',9852,300,LINEAR],['R',1158,133],['F',1717,300],['R',8208,3600],['R',6179,3600]]},
 'Maximum Detail Mixed 300 @512':{config:{fit_method:'primeval',num_primitives:300,primeval_resolution:512,allowed_shapes:['mixed']},
  stream:[['S',8262,300,LINEAR,0,.25],['R',1082,133],['S',9642,300,LINEAR,.25,.5],['R',368,1],['S',2942,300,LINEAR,.5,.75],['R',994,133],['R',3616,600]]},
 'Splat 2000 x 3000 @1024':{config:{fit_method:'splat',num_primitives:2000,splat_iterations:3000,splat_resolution:1024,allowed_shapes:['splat']},init:500,
  stream:[['S',6090,3000,LINEAR]]},
 'Gaussian 500 x 600':{config:{fit_method:'gaussian',num_primitives:500,gaussian_iterations:600,gaussian_resolution:512,allowed_shapes:['blurred_circle']},
  stream:[['S',12656,600,[[0,0],[.14,.17],[.3,.4],[.55,.55],[.75,.85],[1,1]]]]},
 'Legacy Triangle 300':{config:{fit_method:'legacy',num_primitives:300,allowed_shapes:['triangle']},
  stream:[['S',39153,300,[[0,0],[.12,.07],[.36,.28],[.62,.56],[.9,.89],[1,1]]]]},
 'Pixel-perfect':{config:{fit_method:'pixel',allowed_shapes:['rect']},stream:[['S',300,1,LINEAR]]},
 // GIF: frames report completion only; some frames are refinements of the last.
 'GIF Primeval 12 frames':{config:{fit_method:'primeval',primeval_turbo:true,num_primitives:1000,animation:true,allowed_shapes:['mixed']},
  frames:[9000,4000,4200,3900,9500,4100,4000,4300,9200,3800,4100,4000]},
};
const at=(points,tau)=>{for(let i=1;i<points.length;i++){const [t0,x0]=points[i-1],[t1,x1]=points[i];if(tau<=t1)return x0+(x1-x0)*(t1===t0?1:(tau-t0)/(t1-t0));}return 1;};

function run(name,spec){
 const animation=!!spec.config.animation,tracker=JobProgress.create(spec.config,{},0);
 const reads=[];let now=0;
 const read=()=>{const v=tracker.read(now);reads.push([now,v.fraction,v.remaining]);};
 const advance=(ms,each)=>{const end=now+ms;while(now<end){now=Math.min(end,now+50);each?.((now-(end-ms))/ms);if(now%250<50)read();}};
 advance(80);if(!animation)tracker.replan({width:1080,height:540,focus:!!spec.focus},now);
 if(spec.focus){tracker.enter('focus',now);advance(spec.focus);}
 tracker.enter('start',now);advance(spec.init||250);
 if(spec.upscale){const [ms,tiles]=spec.upscale;advance(ms,f=>tracker.set('upscale',Math.floor(f*tiles)/tiles,now));}
 if(animation){
  // The worker reports frame 0 of N as soon as the first frame starts fitting.
  tracker.replan({frames:spec.frames.length},now);tracker.fit({step:0,total:1},now);let done=0;
  for(const ms of spec.frames){advance(ms);done++;tracker.fit({step:done/spec.frames.length,total:1},now);}
 }else for(const [kind,ms,total,points,from=0,to=1] of spec.stream){
  if(kind==='S')advance(ms,f=>tracker.fit({step:Math.round((from+(to-from)*at(points,f))*total),total,phase:''},now));
  else if(kind==='F')advance(ms,()=>tracker.fit({step:total,total,phase:'refine'},now));
  else advance(ms,f=>tracker.fit({step:1,total:1,refinementStep:Math.max(1,Math.round(f*total)),refinementTotal:total,phase:'refine'},now));
 }
 advance(600);tracker.finish(now);read();
 const duration=now;let back=0,jump=0,stall=0,deviation=0;
 for(let i=1;i<reads.length;i++){const d=reads[i][1]-reads[i-1][1];back=Math.min(back,d);if(i<reads.length-1)jump=Math.max(jump,d);}
 // Longest stretch (share of run time) in which the bar rose by under 0.5%.
 for(let i=0,j=0;i<reads.length;i++){while(reads[j][1]<reads[i][1]-.005)j++;stall=Math.max(stall,(reads[i][0]-reads[j][0])/duration);}
 for(const [t,f] of reads)deviation=Math.max(deviation,Math.abs(f-t/duration));
 return {name,seconds:Math.round(duration/1000),back,jump,stall,deviation,end:reads.at(-1)[1],reads};
}
const pct=v=>(100*v).toFixed(1)+'%';
for(const [name,spec] of Object.entries(CASES)){
 JobProgress.reset();
 const first=run(name,spec),second=run(name,spec);
 for(const r of [first,second]){
  assert.equal(r.back,0,name+': bar went backwards');
  assert.equal(r.end,1,name+': bar did not finish');
  // At most 5%, or four times the average rise for very short jobs.
  assert.ok(r.jump<Math.max(.05,4*250/(r.seconds*1000||1)),name+': jump '+pct(r.jump));
  assert.ok(r.stall<.12,name+': stalled for '+pct(r.stall)+' of the run');
 }
 // A job of a second or two is dominated by the 0.4 s glide; skip the time checks.
 if(first.seconds>=5){
  assert.ok(second.deviation<=first.deviation+.01,name+': learning made the bar less linear in time');
  assert.ok(second.deviation<.1,name+': calibrated bar is '+pct(second.deviation)+' away from elapsed time');
 }
 const mid=second.reads[Math.floor(second.reads.length/2)];
 console.log('PASS '+name+' ('+first.seconds+' s): max step '+pct(first.jump)+', longest stall '+pct(first.stall)+', off linear time '+pct(first.deviation)+' first run, '+pct(second.deviation)+' calibrated; halfway '+pct(mid[1])+(mid[2]!=null?', '+Math.round(mid[2]/1000)+' s left of '+Math.round((second.reads.at(-1)[0]-mid[0])/1000):''));
}
// Calibration is stored per configuration key.
JobProgress.reset();run('again',CASES['Turbo Mixed 2000 @1024']);
assert.ok(JSON.parse(memory.get(JobProgress.STORE))['primeval:turbo:o:mixed'].seg.length===4,'Turbo segments learned');
console.log('PASS calibration stored per configuration');
for(const [ms,locale,text] of [[40000,'en','40 sec'],[200000,'en','3 min'],[200000,'de','3 Min.']])assert.equal(JobProgress.duration(ms,locale),text);
console.log('PASS localized remaining time');
