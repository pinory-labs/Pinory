import {useEffect,useState} from 'react';
import {useStoreText} from './store-language.tsx';
type Member = {id:string;name:string;publisher:string;original:boolean;changes?:string};
type Page = {source:{id:string;name:string;version:string}|null;items:Member[];nextOffset:number|null};
export function Series({id,request,open,disabled}:{id:string;request:(body:unknown,signal:AbortSignal)=>Promise<Page>;
  open:(item:{id:string})=>void;disabled:boolean}) {
  const {text} = useStoreText(), [offset,page]=useState(0), [rev,retry]=useState(0);
  const [result,set]=useState<Page>(), [error,fail]=useState(false);
  useEffect(()=>{
    const c=new AbortController();
    fail(false);set(undefined);
    request({action:'series',packageId:id,offset},c.signal)
      .then(r=>{if(!c.signal.aborted)set(r);})
      .catch(()=>{if(!c.signal.aborted)fail(true);});
    return ()=>c.abort();
  },[id,offset,rev]);
  if(error)return <p>{text('seriesError')} <button onClick={()=>retry(n=>n+1)}>{text('retry')}</button></p>;
  if(!result||(!offset&&result.items.length<=1&&!result.source))return null;
  return <section className="product-series"><h2>{text('seriesTitle')}</h2>
    {result.source && <p>{text('seriesSource')} <button disabled={disabled} onClick={()=>open(result.source!)}>{result.source.name} · {result.source.version}</button></p>}
    <ul>{result.items.map(item=><li key={item.id}>
      {item.id===id ? <strong aria-current="page">{item.name}</strong> : <button disabled={disabled} onClick={()=>open(item)}>{item.name}</button>}
      {item.original && <small>{text('seriesOriginal')}</small>}{item.id===id && <small>{text('seriesCurrent')}</small>}
      <span>{item.publisher}{item.changes && ` · ${item.changes}`}</span>
    </li>)}</ul>
    {(offset>0||result.nextOffset!==null) && <div className="pagination">
      <button disabled={!offset} onClick={()=>page(Math.max(0,offset-24))}>{text('previous')}</button>
      <button disabled={result.nextOffset===null} onClick={()=>page(result.nextOffset ?? offset)}>{text('next')}</button>
    </div>}
  </section>;
}
