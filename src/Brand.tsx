import {useEffect,useRef} from 'react';
import mark from '../assets/flight-g.svg?no-inline';

function Glint({large=false}:{large?:boolean}){
 const ref=useRef<HTMLElement>(null);
 useEffect(()=>{
  let timer:number,animation:Animation|undefined;
  function show(){
   const node=ref.current;
   if(!node)return;
   if(!document.hidden&&document.hasFocus()&&node.closest('[data-transitions=true]')&&!document.querySelector('.brand-intro,.os-selection-overlay,dialog[open]')){
    const box=node.getBoundingClientRect();
    if(box.width&&box.bottom>0&&box.top<innerHeight){
     animation=node.animate([{backgroundPosition:'110% 50%'},{backgroundPosition:'-10% 50%'}],
      {duration:large?1180:910,easing:'cubic-bezier(.36,.03,.38,1)'});
    }
   }
   timer=window.setTimeout(show,17000+Math.random()*11000);
  }
  timer=window.setTimeout(show,large?7100:4300);
  return ()=>{clearTimeout(timer);animation?.cancel()};
 },[large]);
 return <i ref={ref} className="brand-glint" aria-hidden="true" style={{maskImage:'url("'+mark+'")'}}/>;
}

export function ShiningMark(){
 return <i className="brand-polish" aria-hidden="true"><BrandMark/><Glint/></i>;
}

export function BrandMark({className = '', size = 64}: {className?: string; size?: number}) {
  return <img className={`brand-mark ${className}`} width={size} height={size}
              src={mark} alt="" draggable={false} aria-hidden="true"/>;
}

export function BrandArtwork() {
  return <div className="gtm-artwork" aria-hidden="true">
    <img src={mark} alt="" draggable={false}/><Glint large/>
  </div>;
}
