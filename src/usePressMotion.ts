import {useEffect} from 'react';

type Spring={x:number,v:number};
const spring=(x=0):Spring=>({x,v:0});
function advance(s:Spring,target:number,dt:number){
 // Fixed millisecond substeps keep the bounce consistent at different refresh rates.
 // A quick click must have time to reach its peak before the spring rebounds.
 for(let i=0;i<dt;i++){
  s.v+=(target-s.x)*.00132-s.v*.038;
  s.x+=s.v;
 }
 if(Math.abs(s.x-target)<.0008&&Math.abs(s.v)<.0001){s.x=target;s.v=0}
 return s.x;
}
function buttonAt(target:EventTarget|null){
 const el=target instanceof Element?target.closest('button'):null;
 if(!el||el.disabled||el.closest('[inert],[aria-disabled=true],.desktop-titlebar')||el.matches('[data-press=off]'))return null;
 return el;
}

// One delegated reflection for the entire app. Pointer events may arrive much
// faster than the display refreshes. Do no layout work when the cursor is idle.
function trackReflection(options:{capture:boolean;signal:AbortSignal}){
 let button:HTMLButtonElement|null=null,frame=0,x=0,y=0;
 function clear(){
  cancelAnimationFrame(frame);frame=0;
  if(!button)return;
  delete button.dataset.sheen;
  button.style.removeProperty('--sheen-x');
  button.style.removeProperty('--sheen-y');
  button.style.removeProperty('--sheen-shadow');
  button=null;
 }
 function paint(){
  frame=0;
  if(!button?.isConnected||button.disabled||document.hidden){clear();return}
  const {left,top,width,height}=button.getBoundingClientRect();
  if(!width||!height){clear();return}
  const px=Math.max(0,Math.min(1,(x-left)/width));
  const py=Math.max(0,Math.min(1,(y-top)/height));
  if(!button.dataset.sheen){
   button.dataset.sheen=getComputedStyle(button).position==='static'||button.dataset.pressing==='relative'?'relative':'keep';
  }
  button.style.setProperty('--sheen-x',(px*100).toFixed(2)+'%');
  button.style.setProperty('--sheen-y',(py*100).toFixed(2)+'%');
  button.style.setProperty('--sheen-shadow',((.5-px)*7).toFixed(1)+'px');
 }
 function move(e:PointerEvent){
  if(e.pointerType==='touch'||!e.isPrimary)return;
  const next=buttonAt(e.target);
  if(next!==button){clear();button=next}
  x=e.clientX;y=e.clientY;
  if(button&&!frame)frame=requestAnimationFrame(paint);
 }
 document.addEventListener('pointerover',move,options);
 document.addEventListener('pointermove',move,options);
 document.addEventListener('pointerout',e=>{
  if(button&&!(e.relatedTarget instanceof Node&&button.contains(e.relatedTarget)))clear();
 },options);
 window.addEventListener('blur',clear,options);
 document.addEventListener('visibilitychange',clear,options);
 document.addEventListener('pointercancel',clear,options);
 document.addEventListener('scroll',clear,options);
 return clear;
}
export function usePressMotion(enabled:boolean){
 useEffect(()=>{
  if(!enabled)return;
  const controller=new AbortController(),options={capture:true,signal:controller.signal};
  const clearReflection=trackReflection(options);
  let active:HTMLButtonElement|null=null,frame=0,last=0,held=false,serial:number|string=0;
  let start=0,originX=0,originY=0,x=0,y=0,width=0,height=0,lightX=0,lightY=0;
  let growth=spring(),offsetX=spring(),offsetY=spring(),stretch=spring();
  const reset=()=>{
   cancelAnimationFrame(frame);frame=0;
   if(active){
    delete active.dataset.pressing;
    for(const key of ['--press-scale','--press-pos','--press-x','--press-y','--press-level'])active.style.removeProperty(key);
   }
   held=false;active=null;
  };
  function animate(now:number){
   frame=0;
   if(!active?.isConnected||document.hidden){reset();return}
   const dt=Math.max(1,Math.min(40,Math.round(now-last)));last=now;
   const down=held||now-start<134;
   const amount=advance(growth,down?1:0,dt);
   const shiftX=advance(offsetX,down?8*Math.tanh(x/90):0,dt);
   const shiftY=advance(offsetY,down?8*Math.tanh(y/90):0,dt);
   const pull=advance(stretch,down?.052*Math.tanh(Math.hypot(x,y)/90):0,dt);
   const grow=1+Math.min(.135,21/width,10/height)*amount;
   const ratio=(1+Math.sign(Math.abs(x)-Math.abs(y))*pull);
   const st=active.style;
   st.setProperty('--press-pos',shiftX+'px '+shiftY+'px');
   st.setProperty('--press-scale',(grow*ratio)+' '+(grow/ratio));
   st.setProperty('--press-x',Math.min(width,Math.max(0,lightX+x-shiftX))+'px');
   st.setProperty('--press-y',Math.min(height,Math.max(0,lightY+y-shiftY))+'px');
   st.setProperty('--press-level',String(Math.max(0,Math.min(1,amount))));
   if(!down&&!amount&&!shiftX&&!shiftY&&!pull){reset();return}
   if(!held||growth.v||offsetX.v||offsetY.v||stretch.v)frame=requestAnimationFrame(animate);
  }
  function wake(){
   if(!frame){last=performance.now();frame=requestAnimationFrame(animate)}
  }
  function begin(target:EventTarget|null,id:number|string,px?:number,py?:number){
   const el=buttonAt(target);
   if(!el)return;
   reset();
   const rect=el.getBoundingClientRect();
   width=rect.width;height=rect.height;
   if(!width||!height)return;
   originX=px??rect.left+width/2;originY=py??rect.top+height/2;
   lightX=originX-rect.left;lightY=originY-rect.top;
   x=y=0;growth=spring(.18);offsetX=spring();offsetY=spring();stretch=spring();
   active=el;serial=id;held=true;start=performance.now();
   el.dataset.pressing=getComputedStyle(el).position==='static'||el.dataset.sheen==='relative'?'relative':'keep';
   // Draw a visible first frame now, including on a click that immediately
   // disables a control. Leave action timing and focus entirely to the browser.
   last=start;
   animate(start);
  }
  function release(id:number|string){if(active&&id===serial){held=false;wake()}}
  document.addEventListener('pointerdown',e=>{if(e.isPrimary&&e.button===0)begin(e.target,e.pointerId,e.clientX,e.clientY)},options);
  document.addEventListener('pointermove',e=>{
   if(!active||!held||serial!==e.pointerId)return;
   if(!(e.buttons&1)){release(e.pointerId);return}
   x=e.clientX-originX;y=e.clientY-originY;wake();
  },options);
  window.addEventListener('pointerup',e=>release(e.pointerId),options);
  window.addEventListener('pointercancel',e=>{if(serial===e.pointerId)reset()},options);
  document.addEventListener('keydown',e=>{if(!e.repeat&&[' ','Enter'].includes(e.key))begin(e.target,e.key)},options);
  window.addEventListener('keyup',e=>release(e.key),options);
  window.addEventListener('blur',reset,options);
  document.addEventListener('visibilitychange',reset,options);
  document.addEventListener('pointerout',e=>{if(!e.relatedTarget)release(e.pointerId)},options);
  return ()=>{controller.abort();clearReflection();reset()};
 },[enabled]);
}
