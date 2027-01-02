import {AlertTriangle} from 'lucide-react';
import type {CSSProperties} from 'react';
import {SelectionBurst,burstDuration} from './SelectionBurst';

export function WindowsLogo({eleven=false}:{eleven?:boolean}){
 return <span className={'windows-logo '+(!eleven?'tilted':'')} aria-hidden="true"><i/><i/><i/><i/></span>;
}
export type WindowsChoice={
 version:'10'|'11';
 installed?:'10'|'11';
 stage:'travel'|'title'|'hold'|'reveal'|'dismiss';
 origin:{x:number;y:number;width:number;height:number;color:string};
};
export const windowsChoiceTiming=(mismatch=false)=>({travel:1450,title:450,hold:burstDuration(mismatch)-450+260,reveal:900,dismiss:700});

export function WindowsSelection({choice,onArrived,onTitleShown,onDismissed}:{
 choice:WindowsChoice;onArrived:()=>void;onTitleShown:()=>void;onDismissed:()=>void;
}){
 const mismatch=!!choice.installed&&choice.installed!==choice.version;
 const time=windowsChoiceTiming(mismatch);
 const style={
  '--source-x':choice.origin.x+'px','--source-y':choice.origin.y+'px',
  '--source-scale-x':choice.origin.width/120,'--source-scale-y':choice.origin.height/112.5,
  '--source-ink':choice.origin.color,'--travel-duration':time.travel+'ms',
  '--title-duration':time.title+'ms','--dismiss-duration':time.dismiss+'ms',
 } as CSSProperties;
 const arrived=choice.stage==='title'||choice.stage==='hold';
 return <div className="os-selection-overlay" data-version={choice.version} data-mismatch={mismatch} data-stage={choice.stage}
   style={style} role="status" aria-label={'Выбрана Windows '+choice.version+(mismatch?'. Установлена Windows '+choice.installed:'')}
   onAnimationEnd={e=>{if(e.target===e.currentTarget&&choice.stage==='dismiss')onDismissed()}}>
  {(arrived||choice.stage==='travel')&&<SelectionBurst arrived={arrived} mismatch={mismatch} travel={time.travel}/>}
  <div className="os-choice-mark" onAnimationEnd={e=>{if(e.target===e.currentTarget&&choice.stage==='travel')onArrived()}}>
   {choice.version==='11'?<WindowsLogo eleven/>:
    <svg className="windows-logo" viewBox="0 0 120 112.5" aria-hidden="true">
     <path fill="currentColor" d="M0 8 52.5 4.5V52.5H0ZM60 4 120 0V52.5H60ZM0 60H52.5V108L0 104.5ZM60 60H120V112.5L60 108.5Z"/>
    </svg>}
  </div>
  <div className="os-choice-caption" onAnimationEnd={e=>{if(e.target===e.currentTarget&&choice.stage==='title')onTitleShown()}}>
   <b>Windows {choice.version}</b>
   {mismatch&&<span className="os-mismatch-note"><AlertTriangle size={17} strokeWidth={2}/>Установлена Windows {choice.installed}</span>}
  </div>
 </div>;
}
