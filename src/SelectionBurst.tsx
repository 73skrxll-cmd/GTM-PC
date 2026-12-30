import {useLayoutEffect,useRef} from 'react';
import {playCue} from './sounds';

// Short, single-shot effect. Motion is derived from elapsed time so a slow
// frame or a change in display frequency cannot stretch out the transition.
// Both uploaded effects peak 150 ms into the flash. Red has a 660 ms build-up.
const lead=(wrong:boolean)=>wrong?660:0;
export const burstDuration=(wrong:boolean)=>(wrong?2221.5:1529.5)-lead(wrong);
function sparks(){
 let seed=4271;
 const next=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
 return Array.from({length:320},(_,i)=>{
  const angle=i*2.39996323+next()*.14,depth=.32+.68*next();
  const speed=195+next()*415;
  return {
   x:Math.cos(angle),y:Math.sin(angle),distance:speed,
   width:.8+depth*2.15,streak:i%3===0,delay:next()*90,
   drag:3+next()*2.2,gravity:12+next()*70,life:690+next()*455,
   tint:Math.floor(next()*4),shine:depth,twist:next()*30-15
  };
 });
}
const particles=sparks();
const clamp=(t:number)=>Math.max(0,Math.min(1,t));
const dark=['#27f7a2','#5bffab','#13d378','#bdffe2'];
const light=['#089151','#05aa60','#006d46','#009955'];

const red=['#ff4549','#ff6965','#ff2b3c','#ffc8bc'];
const redDay=['#ad1521','#cb2633','#d4382d','#ba1228'];
const smooth=(t:number)=>clamp(t)**2*(3-2*clamp(t));

// Dust arrives in loose, curved streams. Each trail follows the same path
// as its head, accelerating as it disappears behind the Windows mark.
function makeIncoming(){
 let seed=581;
 const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
 return Array.from({length:152},(_,index)=>{
  const angle=index*2.39996323+.3*random();
  const depth=random();
  const finish=-515*(1-random())**2+random()*54;
  return {angle,depth,finish,span:490+random()*550,range:255+random()*420,
    curve:(.17+random()*.42)*(random()<.33?-1:1),tint:Math.floor(random()*4)};
 });
}
const incoming=makeIncoming();

function gather(c:CanvasRenderingContext2D,elapsed:number,colors:string[],toCSS:number){
 const strength=smooth((elapsed+1230)/580);
 if(!strength||elapsed>=60)return;
 c.save();
 c.lineCap='round';
 for(const p of incoming){
  const u=1+(elapsed-p.finish)/p.span;
  if(u<=0||u>=1)continue;
  const opacity=strength*smooth(u/.32)*smooth((1-u)/.12)*(.29+.68*p.depth);
  const position=(v:number)=>{
   const a=p.angle+p.curve*(1-v*v);
   const r=48/Math.max(.4,toCSS)+p.range*(1-.18*v-.82*v**2.95);
   return [Math.cos(a)*r*1.14,Math.sin(a)*r*.82];
  };
  const [x,y]=position(u);
  const [tx,ty]=position(Math.max(0,u-(6+13*p.depth)/p.span));
  const color=colors[p.tint];
  const width=.65+p.depth*1.8;
  const trail=c.createLinearGradient(tx,ty,x,y);
  trail.addColorStop(0,color+'00');trail.addColorStop(1,color);
  c.strokeStyle=trail;c.globalAlpha=opacity;c.lineWidth=width;
  c.beginPath();c.moveTo(tx,ty);c.lineTo(x,y);c.stroke();
  const r=3+width*2.3;
  const glow=c.createRadialGradient(x,y,0,x,y,r);glow.addColorStop(0,color);glow.addColorStop(1,color+'00');
  c.globalAlpha=opacity*.60;c.fillStyle=glow;c.fillRect(x-r,y-r,2*r,2*r);
  c.globalAlpha=opacity;c.fillStyle=color;c.fillRect(x-width/2,y-width/2,width,width);
 }
 c.restore();
}

export function drawSelectionBurst(canvas:HTMLCanvasElement,elapsed:number,bright:boolean,mismatch=false){

 const c=canvas.getContext('2d');
 if(!c)return;
 const w=canvas.width,h=canvas.height;
 c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,w,h);
 const length=burstDuration(mismatch);
 if(elapsed>=length)return;
 const scale=Math.min(w/1440,h/900);
 if(!scale)return;
 // The burst scales with the viewport. The mark and label stay in CSS pixels.
 const toCSS=scale*(canvas.clientWidth||w)/w;
 c.setTransform(scale,0,0,scale,w/2,h/2);
 c.save();
 const palette=mismatch?(bright?redDay:red):(bright?light:dark);
 const t=clamp(elapsed/length);
 // Fast initial spray, then let the remaining sparks drift as the glow fades.
 const motion=elapsed*.43+505*(1-Math.exp(-elapsed/520));
 const gatherLight=smooth((elapsed+1160)/1130);
 const core=smooth((elapsed+670)/760);
 const flash=smooth((elapsed+195)/355);
 const settle=smooth((elapsed-155)/195);
 const bloom=(.13*gatherLight+.14*core+.73*flash-.28*settle)*(1-t*t)**1.65;
 const halo=(radius:number,yscale:number,alpha:number)=>{
  c.save();
  c.scale(1,yscale);
  const g=c.createRadialGradient(0,0,0,0,0,radius);
  g.addColorStop(0,mismatch?'#ff3e42':bright?'#3eff96':'#24ef89');
  g.addColorStop(.38,mismatch?'#ff1a308c':bright?'#10ec85b0':'#00e68188');
  g.addColorStop(.7,mismatch?'#d0001c39':bright?'#0de77d36':'#00b66629');
  g.addColorStop(1,mismatch?'#a9001800':'#00a95600');
  c.globalAlpha=alpha;c.fillStyle=g;c.fillRect(-radius,-radius,2*radius,2*radius);c.restore();
 }
 halo(210+225*smooth((elapsed+930)/1070)+395*(1-Math.exp(-4.2*t)),.77,bloom*(bright?.68:.84));
 halo(145+60*core+240*t,.95,bloom*(bright?.42:.51));
 halo(205+485*flash,.046,.64*smooth((elapsed+85)/212)*(1-smooth((elapsed-125)/305)));
 gather(c,elapsed,palette,toCSS);
 if(elapsed<0){c.restore();return}
 c.lineCap='round';
 for(const p of particles){
  const u=(motion-p.delay)/p.life;
  if(u<0||u>=1)continue;
  const offset=p.distance*(1-Math.exp(-p.drag*u)),r=64+offset;
  const x=p.x*r*1.2-p.twist*u*p.y,y=p.y*r*.81+p.twist*u*p.x+p.gravity*u*u;
  const streak=p.streak?48*Math.exp(-4.3*u)+3:1.8;
  const length=streak*p.shine;
  // Keep the entire stroke, including its trailing end, clear of the label.
  const marginX=Math.abs(x*toCSS)-Math.abs(p.x*length*toCSS)-(mismatch?130:104);
  const marginY=Math.abs(y*toCSS-(mismatch?125:107))-Math.abs(p.y*length*toCSS)-(mismatch?49:25);
  const textSpace=clamp(marginX/32)+clamp(marginY/25);
  const visibility=clamp(textSpace)*clamp(((Math.hypot(x,y)-length)*toCSS-81)/30);
  if(!visibility)continue;
  const fade=(1-smooth((t-.72)/.28))*clamp(1.34*(1-u*u)*clamp((1-u)*2.4)*p.shine*visibility);
  c.globalAlpha=fade;
  c.strokeStyle=palette[p.tint];
  c.lineWidth=p.width*(1-.45*u);
  c.beginPath();c.moveTo(x,y);c.lineTo(x-p.x*length,y-p.y*length);
  c.stroke();
  if(p.shine>.8){
   const r=p.width*3.1;
   const glow=c.createRadialGradient(x,y,0,x,y,r);
   glow.addColorStop(0,palette[p.tint]);glow.addColorStop(1,palette[p.tint]+'00');
   c.fillStyle=glow;c.globalAlpha=.36*fade;
   c.fillRect(x-r,y-r,2*r,2*r);
  }
 }
 c.restore();
}

export function SelectionBurst({arrived,mismatch,travel}:{arrived:boolean;mismatch:boolean;travel:number}){
 const ref=useRef<HTMLCanvasElement>(null);
 const played=useRef(false);
 const clip=useRef<HTMLAudioElement|undefined>(undefined);
 useLayoutEffect(()=>{
  const canvas=ref.current!;
  const bright=document.documentElement.dataset.theme==='white';
  const fit=()=>{
   const zoom=Math.min(devicePixelRatio,1.5,1920/Math.max(1,canvas.clientWidth),1200/Math.max(1,canvas.clientHeight));
   canvas.width=Math.round(canvas.clientWidth*zoom);
   canvas.height=Math.round(canvas.clientHeight*zoom);
  };
  fit();
  const start=performance.now();
  let frame=0;
  const offset=lead(mismatch),duration=burstDuration(mismatch);
  const startCue=()=>{
    if(played.current)return;
    played.current=true;
    clip.current=playCue(mismatch?'mismatch':'selection');
  };
  if(arrived)startCue();
  const draw=(now:number)=>{
   const elapsed=Math.max(0,now-start);
   // If the CSS flight stalls, hold the gathering light until the logo arrives.
   if(!arrived&&offset&&elapsed>=travel-offset)startCue();
   let phase=arrived?elapsed:Math.min(-.01,elapsed-travel);
   // Follow the decoded sound through scheduling jitter. Muted, suspended
   // and rejected playback still use the monotonic visual clock.
   const audio=clip.current;
   if(arrived&&audio&&!audio.paused&&audio.currentTime>0){
     const beat=audio.currentTime*1000-offset;
     if(Math.abs(beat-elapsed)<220)phase=Math.max(0,beat);
   }
   drawSelectionBurst(canvas,phase,bright,mismatch);
   if(!arrived||phase<duration&&elapsed<duration+225)frame=requestAnimationFrame(draw);
  };
  draw(start);
  window.addEventListener('resize',fit);
  return ()=>{cancelAnimationFrame(frame);window.removeEventListener('resize',fit)};
 },[arrived,mismatch,travel]);
 return <canvas className="os-confirm-burst" ref={ref} aria-hidden="true"/>;
}
