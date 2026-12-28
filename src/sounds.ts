import startup from './sounds/startup.wav';
import tap from './sounds/tap.wav';
import confirm from './sounds/confirm.wav';
import error from './sounds/error.wav';
import notification from './sounds/notification.wav';
import wind from './sounds/wind.wav';

const files={startup,tap,confirm,error,notification,wind};
const preference='gtm-sounds';
let enabled=true;
try { enabled=localStorage.getItem(preference)!=='off' } catch {}
let current:HTMLAudioElement|undefined;
let lastCue=-Infinity;

export const soundsEnabled=()=>enabled;
export function stopCue(){
  current?.pause();
  current=undefined;
}
export function playCue(name:keyof typeof files){
  if(!enabled || document.hidden && name!=='startup')return;
  const now=performance.now();
  if(name==='tap' && now-lastCue<175)return;
  lastCue=now;
  stopCue();
  // Short, locally bundled effects with fixed levels, never stacked.
  const clip=current=new Audio(files[name]);
  void clip.play().catch(()=>{ /* The browser may require a user gesture. */ });
}
export function setSounds(enabledNow:boolean) {
  enabled=enabledNow;
  try { localStorage.setItem(preference,enabled?'on':'off') } catch {}
  if(enabled)playCue('tap');
  else stopCue();
}
export function operationCue(result:{ok:boolean;cancelled?:boolean;noChanges?:boolean}){
  if(!result.cancelled)playCue(!result.ok?'error':result.noChanges?'tap':'confirm');
}
export function listenToActions(){
  const click=(event:MouseEvent)=>{
    if(!event.isTrusted||!(event.target instanceof Element))return;
    if(event.target.closest('[data-quiet],.brand-intro'))return;
    if(event.target.closest('[data-sound=notification][aria-expanded=false]')){playCue('notification');return}
    if(event.target.closest('button:not(:disabled),input[type=checkbox]:not(:disabled),summary,a.brand'))playCue('tap');
  };
  document.addEventListener('click',click,true);
  return ()=>document.removeEventListener('click',click,true);
}
