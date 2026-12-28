import {useEffect,useRef} from 'react';
import {introTiming,makeIntroScene} from './intro-scene';
import {playCue,stopCue} from './sounds';
import './brand-intro.css';

export function BrandIntro({onFinish}:{onFinish:()=>void}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const stage=canvas.current!;
    const container=stage.parentElement!;
    let frame=0,stopped=false;
    const finish=()=>{if(!stopped){stopped=true;onFinish()}};
    const hasDialog=()=>!!document.querySelector('[aria-modal=true]');
    const skip=(event:KeyboardEvent)=>{
      if(hasDialog()||event.defaultPrevented)return;
      if(['Escape','Enter',' '].includes(event.key)){event.preventDefault();finish()}
    };
    const resize=()=>{
      const scale=Math.min(devicePixelRatio,1920/Math.max(1,stage.clientWidth),1200/Math.max(1,stage.clientHeight));
      stage.width=Math.max(1,Math.round(stage.clientWidth*scale));
      stage.height=Math.max(1,Math.round(stage.clientHeight*scale));
    };
    let timeout=setTimeout(finish,12000);
    document.addEventListener('keydown',skip);
    window.addEventListener('resize',resize);
    // Electron may paint the first frame while its native window is still hidden.
    // Wait for 'show', including on repeat launches with a saved Windows choice.
    Promise.resolve(window.lagophone?.whenWindowShown?.()).then(()=>{
      if(stopped)return;
      clearTimeout(timeout);
      timeout=setTimeout(finish,6200);
      resize();
      const draw=makeIntroScene(stage);
      let start:number|undefined;
      const tick=(now:number)=>{
        if(stopped)return;
        if(hasDialog()){finish();return}
        if(start===undefined){start=now;playCue('startup')}
        const elapsed=now-start;
        if(elapsed>=introTiming.end){finish();return}
        container.dataset.phase=elapsed<introTiming.flight?'light':elapsed<introTiming.settled?'flight':'settled';
        if(elapsed>introTiming.reveal){
          // Fade through the dark background so the two wordmarks never
          // sit over one another on the first-run Windows picker.
          const t=(elapsed-introTiming.reveal)/(introTiming.end-introTiming.reveal);
          const fade=(u:number)=>1-u*u*(3-2*u);
          stage.style.opacity=String(fade(Math.min(1,t/.5)));
          container.style.opacity=String(fade(Math.max(0,2*t-1)));
        }
        draw(elapsed);
        frame=requestAnimationFrame(tick);
      };
      frame=requestAnimationFrame(tick);
    }).catch(finish);
    return ()=>{
      stopped=true;stopCue();clearTimeout(timeout);cancelAnimationFrame(frame);
      document.removeEventListener('keydown',skip);
      window.removeEventListener('resize',resize);
    };
  },[onFinish]);
  return <div className="brand-intro" data-phase="light" onClick={onFinish}>
    <canvas ref={canvas} aria-hidden="true"/>
    <button type="button" className="intro-skip">Пропустить <kbd>Esc</kbd></button>
  </div>;
}
