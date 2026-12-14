import {useEffect,useState} from 'react';
import type {SpoolRecord} from '../types';
import {addSample,available,identity,label,readBook,validSwatch,type Swatch} from '../utils/swatch';

function download(name:string,text:string){
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
const field='border border-slate-300 rounded-lg p-2 bg-white min-w-0 w-full';
const empty=()=>({id:'',layers:'1',grams:''});
export function SwatchBook({spools,target,scope,setTarget}:{spools:SpoolRecord[];target:string;scope:string;setTarget:(hex:string)=>void}){
  const key='spoolvault_swatches_v1:'+scope;
  const [rows,setRows]=useState<Swatch[]>([]);
  const [invalid,setInvalid]=useState(false);
  const [draft,setDraft]=useState([empty(),empty()]);
  const [height,setHeight]=useState('0.2');
  const [observed,setObserved]=useState('');
  const [notes,setNotes]=useState('');
  const [notice,say]=useState('');
  const [query,search]=useState('');
  useEffect(()=>{
    const load=()=>{
      try{setRows(readBook(localStorage.getItem(key)));setInvalid(false);}
      catch{setRows([]);setInvalid(true);}
    };
    load();
    window.addEventListener('storage',load);
    return ()=>window.removeEventListener('storage',load);
  },[key]);
  const stack=draft.flatMap(d=>{
    const s=spools.find(r=>r.id===d.id);
    return s?[{roll:identity(s),layers:Number(d.layers),grams:Number(d.grams)}]:[];
  });
  const edit=(index:number,value:Partial<ReturnType<typeof empty>>)=>{
    setDraft(draft.map((d,i)=>i===index?{...d,...value}:d));say('');
  };
  const save=()=>{
    try{
      const record={stack,target,observed:observed.trim().toUpperCase(),height:Number(height),notes,
        id:'SV-'+crypto.randomUUID().slice(0,8).toUpperCase(),date:new Date().toISOString()};
      if(stack.length!==draft.length||!validSwatch(record)){
        say('Choose distinct rolls of the same material and diameter. Enter positive layer counts, height, grams and an observed #RRGGBB colour.');return;
      }
      setRows(addSample(localStorage,key,record));
      say('Saved '+record.id+'. Inventory unchanged.');
      setObserved('');setNotes('');search('');
    }catch{say('Could not verify the save. Check browser storage before retrying.');}
  };
  return <section className="bg-white rounded-xl border border-slate-200 p-5 text-sm space-y-3">
    <h2 className="font-bold">Printed swatches ({rows.length})</h2>
    <p className="text-xs text-slate-600">Saved in this browser only, separately from inventory backups. Recording a sample never deducts filament.</p>
    {invalid&&<p role="alert">Swatch storage cannot be read. Saving is blocked to protect existing records.</p>}
    <details className="border rounded-lg p-3 border-slate-200">
      <summary className="font-semibold text-purple-800 cursor-pointer">Record a printed sample for {target}</summary>
      <form className="mt-3 space-y-3" onSubmit={e=>{e.preventDefault();save();}}>
        <p className="text-xs">Enter the actual print order, bottom to top. Use slicer grams including waste for each roll.</p>
        {draft.map((d,i)=><div key={i} className="grid grid-cols-2 lg:grid-cols-[minmax(0,1fr)_6rem_7rem] gap-2 text-xs">
          <label className="col-span-2 lg:col-span-1">Roll {i+1}
            <select required className={field} value={d.id} onChange={e=>edit(i,{id:e.target.value})}>
              <option value="">Select spool</option>
              {spools.map(s=><option key={s.id} value={s.id}>{s.spoolCode} · {s.material} · {s.colorName} · {s.remainingWeightG}g</option>)}
            </select></label>
          <label>Layers<input className={field} required type="number" min="1" max="10000" value={d.layers} onChange={e=>edit(i,{layers:e.target.value})}/></label>
          <label>Grams<input className={field} required type="number" min="0.001" max="10000" step="0.001" value={d.grams} onChange={e=>edit(i,{grams:e.target.value})}/></label>
        </div>)}
        <div className="flex gap-4 text-purple-800 text-xs">
          {draft.length<3&&<button type="button" onClick={()=>setDraft([...draft,empty()])}>+ Add roll</button>}
          {draft.length>1&&<button type="button" onClick={()=>setDraft(draft.slice(0,-1))}>Remove last roll</button>}
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <label>Layer height (mm)<input className={field} required type="number" min="0.001" step="0.001" max="2" value={height} onChange={e=>setHeight(e.target.value)}/></label>
          <label>Observed colour<input required className={field} placeholder="#RRGGBB" pattern="#[0-9a-fA-F]{6}" value={observed} onChange={e=>setObserved(e.target.value)}/></label>
        </div>
        <label className="block text-xs">Print notes<textarea className={field} placeholder="Backing, nozzle, surface finish, lighting…" maxLength={600} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
        <button disabled={invalid} className="rounded-lg bg-purple-800 px-4 py-2 text-white disabled:opacity-40">Save printed swatch</button>
        <p role="status">{notice}</p>
      </form>
    </details>
    {!!rows.length&&<>
      <div className="flex gap-2"><input className={field} aria-label="Search printed swatches" placeholder="Search code, colour, material or notes" value={query} onChange={e=>search(e.target.value)}/>
      <button className="text-purple-800 shrink-0" onClick={()=>download('SpoolVault-swatches.json',JSON.stringify(rows,null,2))}>Export JSON</button></div>
      <div className="max-h-96 overflow-auto divide-y divide-slate-200">
        {rows.filter(s=>label(s).toLowerCase().includes(query.trim().toLowerCase())).map(s=><article key={s.id} className="py-3 text-xs space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <strong>{s.id}</strong><span>{s.date.slice(0,10)}</span>
            <button onClick={()=>setTarget(s.target)} className="underline inline-flex items-center gap-1"><span className="rounded border w-5 h-5" style={{background:s.target}}/>Target {s.target}</button>
            <span className="rounded border w-5 h-5" style={{background:s.observed}}/>Observed {s.observed}
          </div>
          <div>Bottom to top · {s.height} mm per layer</div>
          {s.stack.map(({roll,layers,grams})=>{
            const left=available(roll,spools);
            return <div key={roll.id}>{roll.spoolCode} · {roll.brand} {roll.material} {roll.colorName} · {layers} layers · {grams}g
              <strong className={left>=grams?'text-emerald-800':'text-amber-800'}> · {left>=grams?'In stock':left>0?Number((grams-left).toFixed(3))+'g short':'Unavailable or changed'}</strong></div>;
          })}
          <p className="whitespace-pre-wrap break-words">{s.notes}</p>
          <button className="text-purple-800 underline" onClick={()=>download(s.id+'.txt',label(s))}>Download sample label</button>
        </article>)}
      </div>
    </>}
  </section>;
}
