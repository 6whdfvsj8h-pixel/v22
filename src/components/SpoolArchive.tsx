import {useEffect,useState} from 'react';
import type { Archive, SavedRoll, ArchiveChange } from '../utils/spoolArchive';
import {DestructiveConfirmDialog} from './DestructiveConfirmDialog';

type Props = {
  archive:Archive|null; session:string; shelves:string[]; cloud:boolean;
  commit:(change:ArchiveChange,shelf:string)=>Promise<void>;
};

export function SpoolArchive({archive,session,shelves,cloud,commit}:Props) {
  const [open,setOpen]=useState(false);
  const [selection,select]=useState<{row:SavedRoll;revision:number;action:'restore'|'purge'}|null>(null);
  const [shelf,setShelf]=useState('');
  const [search,setSearch]=useState('');
  useEffect(()=>{if(!archive) select(null);},[archive]);
  if (!archive) return <p role="status" className="p-3 text-sm text-amber-800">Archive unavailable. Removal is paused until the archive can be verified.</p>;
  const rows=archive.rows.filter(({spool:s})=>[s.spoolCode,s.brand,s.material,s.colorName].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const choose=(row:SavedRoll,action:'restore'|'purge')=>{
    select({row,action,revision:archive.revision});
    setShelf(shelves.includes(row.spool.location)?row.spool.location:shelves[0]??'');
  };
  const purge=selection?.action==='purge';
  const roll=selection?.row.spool;
  const download=()=>{
    const url=URL.createObjectURL(new Blob([JSON.stringify({format:'spoolvault_archive_v1',...archive},null,2)],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=url;
    link.download='spoolvault-archive-'+new Date().toISOString().slice(0,10)+'.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  };
  return <section aria-label="Recoverable spool archive" className="bg-white rounded-xl border border-slate-200 text-sm">
    <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)} className="w-full text-left font-semibold px-4 py-3 text-slate-800">
      {open?'Hide archive':'Open archive'} ({archive.rows.length})
    </button>
    {open && <div className="px-4 pb-4 space-y-3">
      <p className="text-slate-600">{cloud?'Shared by both machines.':'Stored on this machine.'} No automatic expiry. The inventory backup excludes archived rolls. Download them separately for reference.</p>
      <div className="flex flex-wrap gap-3">
        <input aria-label="Search archive" className="border rounded px-3 py-2" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Code, brand, material or colour"/>
        <button type="button" className="text-blue-800 underline" disabled={!archive.rows.length} onClick={download}>Download archive JSON</button>
      </div>
      {!rows.length && <p>{archive.rows.length?'No matching records.':'No archived spools yet.'}</p>}
      <ul className="max-h-96 overflow-auto divide-y divide-slate-100">{rows.map(row=>{
        const s=row.spool;
        return <li key={JSON.stringify([row.session,s.id])} className="py-3 flex flex-wrap items-center gap-3">
          <div className="flex-1 min-w-48"><strong>{s.spoolCode}</strong> · {s.brand} {s.material} · {s.colorName} · {s.remainingWeightG}g
            <div className="text-xs text-slate-500">{row.reason} · {new Date(row.saved).toLocaleString('en-GB')} · {s.status===2?'Finished':'Active'} · {s.location}</div>
          </div>
          {row.session===session?<button type="button" aria-label={'Recover '+s.spoolCode} className="rounded bg-emerald-800 px-3 py-2 text-white" onClick={()=>choose(row,'restore')}>Recover</button>:<span>Previous dataset</span>}
          <button type="button" aria-label={'Permanently delete '+s.spoolCode} className="text-red-800 px-2 py-2" onClick={()=>choose(row,'purge')}>Delete permanently</button>
        </li>;
      })}</ul>
    </div>}
    {selection && roll && <DestructiveConfirmDialog isOpen title={(purge?'Permanently delete ':'Recover ')+roll.spoolCode+'?'}
      variant={purge?'danger':'warning'} requiredPhrase={purge?'DELETE '+roll.spoolCode:undefined}
      details={[{label:'Roll',value:roll.brand+' · '+roll.material+' · '+roll.colorName},{label:'Weight',value:roll.remainingWeightG+'g'},{label:'Archive',value:cloud?'Shared account':'Local workstation'}]}
      consequences={purge?['This removes the archive copy. You cannot undo this in SpoolVault.','Existing exports and backups remain unchanged.']:[
        'Return the original code, weight and '+(roll.status===2?'Finished':'Active')+' status to inventory.','Hardware assignments and usage history stay unchanged.']}
      extraContent={purge?undefined:<label>Return to shelf <select value={shelf} onChange={e=>setShelf(e.target.value)} className="border rounded p-2">
        {shelves.map(name=><option key={name}>{name}</option>)}</select></label>}
      confirmDisabled={!purge&&!shelves.includes(shelf)} confirmDisabledReason={!purge&&!shelves.includes(shelf)?'Create a shelf first.':null}
      confirmLabel={purge?'Delete permanently':'Return to inventory'} onCancel={()=>select(null)}
      onConfirm={async()=>{
        try {
          await commit({remove:selection.row,revision:selection.revision,action:selection.action},shelf);
          select(null);
          return {ok:true};
        } catch(e){return {ok:false,error:String(e)};}
      }}/>}
  </section>;
}
