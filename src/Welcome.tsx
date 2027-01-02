import type {ReactNode} from 'react';
import {ArrowRight, CheckCircle2, ShieldCheck} from 'lucide-react';
import {version} from '../package.json';
import {ShiningMark, BrandArtwork} from './Brand';
import {WindowsLogo, type WindowsChoice} from './WindowsSelection';

type Version = WindowsChoice['version'];
type WelcomeProps = {
  detected?: Version;
  wrongChoice?: boolean;
  demo: boolean; readError?:boolean; onRetry?:()=>void;
  selecting?: Version;
  disabled: boolean;
  onChoose: (version: Version, button: HTMLButtonElement) => void;
  settings: ReactNode;
};

export function Welcome({readError,onRetry,wrongChoice,detected, demo, selecting, disabled, onChoose, settings}: WelcomeProps) {
  return <>
    <div className="welcome-strip">
      <div className="welcome-brand">
        <div className="welcome-emblem"><ShiningMark/></div>
        <div>GTM PC<small className="brand-motto">Get The Most of PC</small></div>
      </div>
      {settings}
    </div>
    <div className="welcome-content">
      <div className="welcome-setup">
        <h1>Выберите версию <br/>Windows</h1>
        {readError?<p role="alert">Не удалось определить Windows. <button className="button secondary" onClick={onRetry}>Проверить снова</button></p>:wrongChoice&&detected?<p role="alert">Установлена Windows {detected}. Выберите её для первого запуска.</p>:<p>От версии системы зависят доступные настройки и рекомендации по драйверам.</p>}
        <div className="os-options">
          {(['10','11'] as const).map(v => {
            const found = detected === v;
            return <button key={v} data-quiet onClick={e => onChoose(v,e.currentTarget)} disabled={disabled}
                           data-detected={found} className={'os-card'+(selecting===v?' is-selecting':'')}>
              <WindowsLogo eleven={v==='11'}/>
              <strong>Windows {v}</strong>
              {found && <small><CheckCircle2 size={14}/>Обнаружена</small>}
              <ArrowRight size={19}/>
            </button>;
          })}
        </div>
        <div className="welcome-safe"><ShieldCheck size={17}/>Выбор версии не меняет настройки ПК.</div>
      </div>
      <BrandArtwork/>
    </div>
    <footer><span>GTM PC <b>/</b> {version}</span>
      {demo && <span className="demo-welcome">Предпросмотр с демонстрационными данными</span>}
    </footer>
  </>;
}
