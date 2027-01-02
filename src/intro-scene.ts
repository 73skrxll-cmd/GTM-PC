import master from '../assets/flight-g.svg?raw';

// One source for the sidebar, light/dark artwork and the separate moving parts.
const paths=new DOMParser().parseFromString(master,'image/svg+xml');
const shape=(id:string)=>new Path2D(paths.getElementById(id)!.getAttribute('d')!);
const crown=shape('crown'), bar=shape('bar'), wake=shape('wake'), jet=shape('jet');
export const introTiming={flight:1050,settled:2160,reveal:3190,end:3610};

type Brush=CanvasRenderingContext2D;
const unit=(t:number)=>Math.max(0,Math.min(1,t));
const ease=(t:number)=>{const u=unit(t);return u*u*(3-2*u)};
const step=(t:number,start:number,end:number)=>ease((t-start)/(end-start));
const after=(x:number,width:number)=>Math.exp(-((x/width)**2));

// Custom extended lettering, cut at a common angle. Shared light passes over
// every letter in the same coordinate system, independent of OS font loading.
const lettering=[
 'M126 31H94Q92 23 81 23H46Q32 23 32 37V63Q32 77 46 77H83Q96 77 96 65V62H63L69 43H126V68Q126 100 90 100H38Q0 100 0 66V34Q0 0 38 0H90Q126 0 126 31Z',
 'M136 0H256V25H212V100H180V25H136Z',
 'M268 100V0H314L345 60L377 0H422V100H392V32L357 100H333L298 32V100Z',
 'M470 100V0H556Q592 0 592 33V40Q592 73 556 73H502V100ZM502 24V49H548Q560 49 560 38V35Q560 24 548 24Z',
 'M729 36H697Q696 24 683 24H648Q633 24 633 38V62Q633 76 648 76H683Q696 76 697 64H729Q729 100 690 100H640Q601 100 601 65V35Q601 0 640 0H690Q729 0 729 36Z'
].map(d=>new Path2D(d));

function light(c:Brush,x:number,y:number,width:number,height:number,color:string,opacity:number){
 if(opacity<0.002)return;
 c.save();
 c.translate(x,y);
 c.scale(width,height);
 c.globalAlpha*=unit(opacity);
 const gradient=c.createRadialGradient(0,0,0,0,0,1);
 gradient.addColorStop(0,color);
 gradient.addColorStop(1,'transparent');
 c.fillStyle=gradient;
 c.fillRect(-1,-1,2,2);
 c.restore();
}
function silver(c:Brush,y:number,h:number){
 const g=c.createLinearGradient(0,y,0,y+h);
 g.addColorStop(0,'#ffffff');
 g.addColorStop(.22,'#f1f5ff');
 g.addColorStop(.51,'#cbd4e4');
 g.addColorStop(.58,'#b3c0d3');
 g.addColorStop(.98,'#f6fbff');
 return g;
}
function sweep(c:Brush,x:number){
 const g=c.createLinearGradient(x-157,0,x+157,83);
 g.addColorStop(0,'transparent');
 g.addColorStop(.4,'#cfeaff52');
 g.addColorStop(.53,'#ffffffea');
 g.addColorStop(.78,'#b4d7ff32');
 g.addColorStop(1,'transparent');
 return g;
}

function wordmark(c:Brush,ms:number){
 const travel=step(ms,0,1800), slit=-118+travel*1078;
 c.save();
 c.translate(-204,-75);
 c.transform(1,0,-.165,1,16.5,0);
 const tone=silver(c,0,100),reflection=sweep(c,slit);
 const pass=sweep(c,-250+step(ms,1770,2850)*1310);
 for(let i=0;i<lettering.length;i++){
  const path=lettering[i],show=step(ms,75+i*195,950+i*190);
  c.save();
  c.translate(0,10*(1-show));
  c.strokeStyle=reflection;
  c.lineWidth=1.6;
  c.stroke(path);
  c.globalAlpha=show*(.53+.47*step(ms,1380,2150));
  c.fillStyle=tone;
  c.fill(path,'evenodd');
  c.globalAlpha=.88;
  c.fillStyle=reflection;
  c.fill(path,'evenodd');
  c.fillStyle=pass;
  c.fill(path,'evenodd');
  c.restore();
 }
 c.restore();
 const glimmer=step(ms,0,300)*after(ms-850,555);
 light(c,slit-187,-73,155,28,'#96caff',.42*glimmer);
 light(c,slit-187,-73,96,1.8,'#e3faff',.93*glimmer);

 const caption=step(ms,1770,2430);
 if(caption>0){
  c.save();
  const text='GET THE MOST OF PC';
  c.font='550 21px "Inter Variable", sans-serif';
  c.textBaseline='middle';
  const widths=Array.from(text,g=>c.measureText(g).width);
  const gap=9+6*(1-caption);
  const span=widths.reduce((sum,w)=>sum+w,0)+gap*(text.length-1);
  let left=168-span/2;
  c.globalAlpha=caption;
  c.fillStyle='#a5b4cb';
  for(let i=0;i<text.length;i++){
   c.fillText(text[i],left,70+5*(1-caption));
   left+=widths[i]+gap;
  }
  for(const sign of [-1,1]){
   const head=168+sign*(span/2+27),end=168+sign*366;
   const line=c.createLinearGradient(head,0,end,0);
   line.addColorStop(0,'#758cae');line.addColorStop(1,'#33455c22');
   c.fillStyle=line;
   c.fillRect(head,69,(end-head)*caption,1.2);
  }
  c.restore();
 }
}

// The aircraft flies as a rigid vector along the curve's tangent. Its final
// orientation, position and canopy are exactly those of the static emblem.
function route(progress:number){
 const p=unit(progress),q=1-p;
 const x=-910*q*q*q+3*6*q*q*p+3*7*q*p*p+145*p*p*p;
 const y=712*q*q*q+3*649*q*q*p+3*365*q*p*p+258*p*p*p;
 const dx=916*q*q+2*q*p+138*p*p;
 const dy=-63*q*q-568*q*p-107*p*p;
 const heading=Math.atan2(dy,dx);
 return {x,y,angle:heading-Math.atan2(-107,138),nx:-Math.sin(heading),ny:Math.cos(heading)};
}
// Draw a continuous, tapered ribbon along each engine's path. Separate
// strokes would overlap at their caps and turn into dots on small screens.
function contrails(c:Brush,speed:number,alpha:number){
 const length=Math.min(speed,.53);
 if(length<.001||alpha<=0)return;
 const points=Array.from({length:43},(_,i)=>route(speed-length*i/42));
 const first=points[0],last=points[42];
 const color=c.createLinearGradient(first.x,first.y,last.x,last.y);
 color.addColorStop(0,'#83deff');
 color.addColorStop(.14,'#218aff');
 color.addColorStop(.44,'#0064ffad');
 color.addColorStop(1,'#005eff00');
 c.save();
 c.globalAlpha=alpha*step(speed,0,.24);
 c.fillStyle=color;
 for(const side of [-1,1]){
  c.beginPath();
  for(const edge of [1,-1]){
   for(let i=0;i<points.length;i++){
    const index=edge===1?i:points.length-1-i;
    const p=points[index],u=index/(points.length-1);
    const offset=side*(8+u*5)+edge*(1-u)*5;
    c.lineTo(p.x+p.nx*offset,p.y+p.ny*offset);
   }
  }
  c.closePath();
  c.fill();
 }
 c.restore();
}
function aircraft(c:Brush,ms:number){
 const flight=unit((ms-introTiming.flight)/(introTiming.settled-introTiming.flight));
 if(flight<=0)return;
 const speed=1-(1-flight)**1.65;
 const a=route(speed);
 contrails(c,speed,1-step(ms,1870,2220));
 const trace=step(ms,1730,2160);
 if(trace>0){
  c.save();
  c.globalAlpha=trace;c.fillStyle='#076bff';c.fill(wake);
  c.restore();
 }
 const scale=.22+.78*speed;
 c.save();
 c.translate(a.x,a.y);
 c.rotate(a.angle);
 c.scale(scale,scale);
 c.translate(-145,-258);
 c.globalAlpha=step(ms,1060,1310);
 c.fillStyle='#f8faff';
 c.fill(jet,'evenodd');
 c.restore();
 const intensity=step(ms,1100,1450)*(1-step(ms,2060,2540));
 light(c,a.x,a.y,103,87,'#186fff',.87*intensity);
 light(c,a.x,a.y,24,17,'#b1e6ff',.96*intensity);
}

function emblem(c:Brush,ms:number){
 c.save();
 c.translate(-541,-138);
 c.scale(276/448,276/448);
 const shine=sweep(c,-250+step(ms,900,1920)*1000);
 const fade=step(ms,760,1900)*(.63+.37*step(ms,1830,2160));
 for(const part of [crown,bar]){
  c.save();
  c.globalAlpha=fade;
  c.fillStyle='#f8faff';c.fill(part);
  c.globalAlpha=.72*(1-step(ms,1590,2050));
  c.strokeStyle=shine;c.lineWidth=2;c.stroke(part);
  c.globalAlpha=.51;
  c.fillStyle=shine;c.fill(part);
  c.restore();
 }
 aircraft(c,ms);
 const glint=after(ms-2110,180);
 light(c,394,84,170,3,'#b7ddff',.82*glint);
 light(c,394,84,66,50,'#73bcff',.49*glint);
 light(c,394,84,11,11,'#ffffff',glint);
 c.restore();
}

export function makeIntroScene(canvas:HTMLCanvasElement) {
 const c=canvas.getContext('2d',{alpha:false})!;
 return (ms:number)=>{
  const width=canvas.width,height=canvas.height;
  c.setTransform(1,0,0,1,0,0);
  c.fillStyle='#030406';
  c.fillRect(0,0,width,height);
  const scale=Math.min(width/2150,height/1250);
  c.setTransform(scale,0,0,scale,width/2,height/2);
  const bloom=step(ms,0,1480),land=after(ms-2140,330);
  light(c,-300,-48,902,525,'#142d52',.28*bloom+.18*land);
  light(c,185,10,724,342,'#233047',.20*bloom);
  light(c,-377,135,466,62,'#125dd3',.095*bloom+.14*land);
  wordmark(c,ms);
  emblem(c,ms);
 };
}
