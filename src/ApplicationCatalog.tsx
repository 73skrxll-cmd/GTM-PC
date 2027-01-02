import {ArrowDownToLine,CheckCircle2,ExternalLink,Info,Search,ShieldCheck,X,LoaderCircle} from 'lucide-react';
import catalog from '../shared/applications.json';

type AppId=keyof typeof catalog;
type Props={
  installed:Record<string,{name:string;version:string}>;
  error:string;
  query:string;
  setQuery:(value:string)=>void;
  category:string;
  setCategory:(value:string)=>void;
  busy:string;
  progress:{id:string;percent:number|null;bytes:number}|null;
  open:(id:AppId)=>Promise<void>;
  download:(id:AppId)=>Promise<void>;
};
const all='Все приложения';
const apps=Object.keys(catalog) as AppId[];
const categories=[all,...new Set(apps.map(id=>catalog[id].category))];
const marks=import.meta.glob<string>('../assets/apps/*.{svg,png,ico}',{eager:true,query:'?url',import:'default'});

function AppMark({id}:{id:AppId}){
  const mask=id==='steam'||id==='discord';
  const extension=mask||id==='firefox'?'svg':id==='memreduct'?'ico':'png';
  const url=marks['../assets/apps/'+id+'.'+extension];
  return <span className={'app-logo logo-'+id} aria-hidden="true">
    {mask?<i style={{maskImage:'url("'+url+'")'}}/>:<img src={url} alt="" draggable={false}/>}
  </span>;
}

export function ApplicationCatalog({installed,error,query,setQuery,category,setCategory,busy,progress,open,download}:Props){
  const filter=query.trim().toLowerCase().replaceAll('ё','е');
  const visible=apps.filter(id=>{
    const a=catalog[id];
    return (category===all||a.category===category)&&
      [a.name,a.desc,a.aliases,a.category].join(' ').toLowerCase().replaceAll('ё','е').includes(filter);
  });
  return <section className="app-catalog" aria-label="Каталог приложений">
    {error&&<p role="status" className="installed-error">{error}</p>}
    <div className="catalog-toolbar">
      <div className="search"><Search size={18}/><input aria-label="Поиск приложений" placeholder="Найти приложение…" value={query} onChange={e=>setQuery(e.target.value)}/>
        {query&&<button aria-label="Очистить поиск" onClick={()=>setQuery('')}><X size={15}/></button>}
      </div>
      <span className="muted"><ShieldCheck size={16}/> Только официальные источники</span>
    </div>
    <div className="tabs" role="group" aria-label="Категории приложений">
      {categories.map(c=><button key={c} aria-pressed={c===category} className={c===category?'selected':''} onClick={()=>setCategory(c)}>{c}</button>)}
    </div>
    <div className="apps-grid">
      {visible.map(id=>{
        const app=catalog[id],local=installed[id];
        const loading=busy===id;
        const action=local?'Скачать повторно':'Скачать';
        const cancel=loading&&progress?.id===id&&progress.percent!==100;
        const amount=progress?.id===id?(progress.percent===null?Math.round(progress.bytes/1048576)+' МБ':progress.percent+'%'):'';
        return <article className="application-card" key={id} data-app={id} aria-labelledby={'app-name-'+id}>
          <div className="app-card-head"><AppMark id={id}/>
            {local?<span className="app-present" title={local.version?'Версия '+local.version:undefined}>
              <CheckCircle2 size={14}/>Установлено{local.version&&<span className="app-version">{local.version}</span>}
            </span>:<span className="tag">{app.category}</span>}
          </div>
          <h3 id={'app-name-'+id}>{app.name}</h3>
          <p>{id==='epic'&&local?'Библиотека игр, магазин и загрузки в одном окне.':app.desc}</p>
          <div className="app-actions">
            <button className="button primary-subtle" disabled={!!busy}
              aria-label={action+' · '+app.name} aria-busy={loading} title={app.file}
              onClick={()=>void download(id)}>
              {loading?(amount?'Загрузка '+amount:'Подготовка…'):action}
              {loading?<LoaderCircle className="spin" size={15}/>:<ArrowDownToLine size={15}/>}
            </button>
            {cancel?<button className="button secondary app-website" title="Отменить загрузку"
              aria-label={'Отменить загрузку · '+app.name} onClick={()=>void window.lagophone?.cancelDownload(id)}><X size={15}/></button>
              :<button className="button secondary app-website" title={'Официальный сайт · '+app.name}
              aria-label={'Официальный сайт · '+app.name} onClick={()=>void open(id)}><ExternalLink size={15}/></button>}
          </div>
        </article>;
      })}
    </div>
    {!visible.length&&<div className="empty"><Search size={30}/><h3>Ничего не найдено</h3>
      <p>Попробуйте другое название или категорию.</p>
      <button className="button secondary" onClick={()=>{setQuery('');setCategory(all)}}>Сбросить фильтры</button></div>}
    <div className="footnote"><Info size={15}/> Выберите папку для сохранения. Когда загрузка завершится, откройте установщик вручную.</div>
  </section>;
}
