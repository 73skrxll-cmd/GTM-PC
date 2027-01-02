import {useEffect,type RefObject} from 'react';
import {nextTweakGuideDelay,readTweakGuide,tweakGuideTiming} from '../shared/tweak-guide.mjs';
import './tweak-guide.css';
const storageKey='gtm-tweaks-guide-v2';
let memory=readTweakGuide(null);
function read(){try{const value=sessionStorage.getItem(storageKey);if(value)memory=readTweakGuide(value)}catch{}return memory}
function write(value:ReturnType<typeof read>){memory=value;try{sessionStorage.setItem(storageKey,JSON.stringify(value))}catch{}}
export function TweakGuide({target,running,blocked,visited}:{target:RefObject<HTMLButtonElement>;running:boolean;blocked:boolean;visited:boolean}){
 useEffect(()=>{
  const button=target.current;
  if(visited||!running||blocked||!button)return;
  const hideOnMove=()=>button.classList.remove('tweak-guide');
  let timer:ReturnType<typeof setTimeout>|undefined,hide:ReturnType<typeof setTimeout>|undefined,disposed=false;
  const schedule=()=>{const delay=nextTweakGuideDelay(read(),Date.now());if(delay!==null)timer=setTimeout(show,delay)};
  const show=()=>{
   if(disposed)return;
   const rect=button.getBoundingClientRect(),root=document.getElementById('root');
   if(!rect||rect.top<34||rect.bottom>innerHeight||root?.inert||document.querySelector('[role="dialog"],[role="alertdialog"]')||['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName||'')){timer=setTimeout(show,tweakGuideTiming.first);return}
   const state=read();if(nextTweakGuideDelay(state,Date.now())===null)return;
   write({...state,shown:state.shown+1,last:Date.now()});button.classList.add('tweak-guide');
   hide=setTimeout(()=>{if(!disposed){hideOnMove();schedule()}},tweakGuideTiming.duration);
  };
  window.addEventListener('resize',hideOnMove);window.addEventListener('scroll',hideOnMove,true);
  schedule();
  return()=>{disposed=true;clearTimeout(timer);clearTimeout(hide);hideOnMove();window.removeEventListener('resize',hideOnMove);window.removeEventListener('scroll',hideOnMove,true)};
 },[running,blocked,visited,target]);
 return null;
}
