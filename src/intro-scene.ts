// Timeline in milliseconds. Positions are in the master artwork's 1536 × 1024 space.
export const introTiming = {flight: 1420, settled: 2660, fade: 3420, reveal: 3640, end: 3890};
const clamp = (x:number) => Math.min(1, Math.max(0, x));
function ease(x:number) {
  const v=clamp(x);
  return v*v*(3-2*v);
}

type Brush = CanvasRenderingContext2D;
function glow(c:Brush,x:number,y:number,w:number,h:number,color:string,strength:number) {
  if(strength<=0)return;
  c.save();
  c.translate(x,y);
  c.scale(w,h);
  c.globalAlpha *= clamp(strength);
  const g=c.createRadialGradient(0,0,0,0,0,1);
  g.addColorStop(0,color);
  g.addColorStop(1,'transparent');
  c.fillStyle=g;
  c.fillRect(-1,-1,2,2);
  c.restore();
}

// Clip on the negative space between wings, exhaust and letters. The settled frame
// is the untouched master, so the launch and the static mark stay in sync.
const jetOutline = 'M120 110H565V323L499 350L493 359L490 369L481 371L474 390L455 397L319 403L311 434H120Z';
const typeOutline = 'M190 447H317L356 424H462Q539 431 635 440Q783 451 969 441L995 441L998 445H1062L1170 431H1430V762H190Z';

export function makeIntroScene(canvas:HTMLCanvasElement,art:HTMLImageElement) {
  const context=canvas.getContext('2d',{alpha:false});
  if(!context)throw Error('Canvas unavailable');
  const c=context;
  const jet=new Path2D(jetOutline);
  const letters=document.createElement('canvas');
  letters.width=1536; letters.height=350;
  const metal=letters.getContext('2d',{willReadFrequently:true})!;
  metal.save();
  metal.translate(0,-418);
  metal.clip(new Path2D(typeOutline));
  metal.drawImage(art,0,0);
  metal.restore();
  // Build an alpha matte once, letting the specular sweep follow the face of the type.
  const pixels=metal.getImageData(0,0,letters.width,letters.height);
  const bytes=pixels.data;
  for(let i=0;i<bytes.length;i+=4){
    const value=bytes[i];
    bytes[i+3]=Math.min(255,value*4);
    if(value<64)bytes[i]=bytes[i+1]=bytes[i+2]=64;
  }
  metal.putImageData(pixels,0,0);
  const surface=document.createElement('canvas');
  surface.width=letters.width; surface.height=letters.height;
  const layer=surface.getContext('2d')!;
  const dust=Array.from({length:108},(_,i)=>({
    x:(i*487.2%2800)-1400, y:(i*113.7%1560)-780, z:1+(i*29%101)/90,
  }));

  function paintType(t:number) {
    layer.clearRect(0,0,1536,350);
    layer.drawImage(letters,0,0);
    layer.globalCompositeOperation='source-atop';
    const x=-300+2250*ease(t/1730);
    const shadow=layer.createLinearGradient(x-300,0,x+520,260);
    shadow.addColorStop(0,'rgba(2,7,13,0)');
    shadow.addColorStop(.4,'rgba(4,8,15,.20)');
    shadow.addColorStop(.7,'rgba(3,8,16,.91)');
    shadow.addColorStop(1,'rgba(0,0,0,1)');
    layer.fillStyle=shadow;
    layer.fillRect(0,0,1536,350);
    const shine=layer.createLinearGradient(x-146,0,x+132,80);
    shine.addColorStop(0,'transparent');
    shine.addColorStop(.4,'rgba(179,218,255,.55)');
    shine.addColorStop(.51,'white');
    shine.addColorStop(1,'transparent');
    layer.fillStyle=shine;
    layer.fillRect(0,0,1536,350);
    layer.globalCompositeOperation='source-over';
    c.globalAlpha=ease((t-170)/360);
    c.drawImage(surface,0,418);
    c.globalAlpha=1;
    const flare=ease((t-95)/305)*(1-ease((t-940)/680));
    glow(c,x,485,570,180,'#7899ce',flare*.49);
    glow(c,x,484,710,4,'#b4d7ff',flare*.85);
    glow(c,x,484,93,26,'#d4ebff',flare);
    glow(c,x,484,34,8,'#ffffff',flare);
  }

  function paintFlight(fraction:number) {
    const p=1-Math.pow(1-clamp(fraction),2.1);
    // Perspective approach. The jet banks out of the turn to arrive
    // at the exact orientation and scale of the jet on the finished mark.
    const d=(1-p)*1740;
    const arc=(distance:number)=>370-138*ease(distance/350)-.000042*distance*distance;
    const angle=-.64*ease(d/510);
    const scale=1/(1+2.25*(1-p));
    const x=484+d,y=arc(d);
    const alpha=ease(fraction*6);
    const lock=ease((fraction-1)/.14);
    const cos=Math.cos(angle)*scale,sin=Math.sin(angle)*scale;
    c.save();
    c.globalAlpha=alpha;
    for(const side of [-1,1]){
      const dx=side*10,dy=-side*11;
      const ex=x+cos*dx-sin*dy,ey=y+sin*dx+cos*dy;
      const length=640+230*(1-p);
      const trail=new Path2D();
      trail.moveTo(ex,ey);
      for(let i=1;i<=38;i++){
        const s=i/38;
        const u=s*length;
        const rise=70*(1-Math.exp(-u/122))-22*s**3;
        const level=-u*(.04+d*.000062);
        trail.lineTo(ex+u,y+rise*(1-ease(d/510))+level*ease(d/510)+(ey-y)*(1-s)**4);
      }
      const beam=c.createLinearGradient(ex,ey,ex+length,ey);
      beam.addColorStop(0,'#2cbaff');
      beam.addColorStop(.10,'#0064ff');
      beam.addColorStop(.60,'#0033dc99');
      beam.addColorStop(1,'#0026ff00');
      c.lineCap='round';
      c.strokeStyle=beam;
      for(const [width,a] of [[35,.12],[17,.40],[9,.94]]){
        c.lineWidth=width*scale;
        c.globalAlpha=alpha*a;
        c.stroke(trail);
      }
      c.globalAlpha=alpha;
      glow(c,ex,ey,105*scale,53*scale,'#005aff',.78);
      glow(c,ex,ey,32*scale,18*scale,'#62eaff',1);
      glow(c,ex,ey,12*scale,10*scale,'#ffffff',1);
    }
    c.translate(x,y);
    c.scale(scale,scale);
    c.rotate(angle);
    c.translate(-484,-370);
    c.clip(jet);
    c.drawImage(art,0,0);
    c.restore();
    return lock;
  }

  return function render(t:number) {
    const {width:w,height:h}=canvas;
    const size=Math.min(w/2000,h/1380);
    c.setTransform(1,0,0,1,0,0);
    c.globalCompositeOperation='source-over';
    c.fillStyle='black';
    c.fillRect(0,0,w,h);
    c.setTransform(size,0,0,size,w/2-780*size,h/2-456*size);
    c.globalCompositeOperation='screen';
    const haze=ease(t/570)*(1-ease((t-2210)/300));
    glow(c,785,407,1250,710,'#0e1c32',.88*haze);
    glow(c,839,665,1170,280,'#0b1425',haze);
    for(const [i,point] of dust.entries()){
      const z=point.z-t*.00013;
      const r=1.65/z;
      c.fillStyle='rgba(187,218,255,'+haze*(.08+.25*Math.pow(Math.sin(i+t*.0015),4))+')';
      c.fillRect(780+point.x/z,456+point.y/z,r,r);
    }
    const travel=introTiming.settled-introTiming.flight;
    const progress=(t-introTiming.flight)/(travel/1.14);
    if(t<introTiming.settled){
      paintType(t);
      if(progress>0){
        const lock=paintFlight(progress);
        if(lock>0){
          c.globalCompositeOperation='source-over';
          c.globalAlpha=lock;
          c.drawImage(art,0,0);
          c.globalAlpha=1;
        }
      }
    }else{
      c.drawImage(art,0,0);
    }
    if(t>introTiming.fade){
      c.globalCompositeOperation='source-over';
      c.fillStyle='rgba(0,0,0,'+ease((t-introTiming.fade)/(introTiming.reveal-introTiming.fade))+')';
      c.fillRect(-w/size,-h/size,3*w/size,3*h/size);
    }
  };
}
