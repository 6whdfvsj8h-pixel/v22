import {useLayoutEffect,useRef,type KeyboardEvent} from 'react';

export function useFormFocus(first:string,busy:boolean,close:()=>void){
  const ref=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const trigger=document.activeElement;
    const initial=ref.current?.querySelector<HTMLInputElement>(first);
    initial?.focus();
    if(initial?.type==='number')initial.select();
    return ()=>{
      if(trigger instanceof HTMLElement && trigger.isConnected)trigger.focus();
      else document.getElementById('inventory-search')?.focus();
    };
  },[first]);
  function onKeyDown(event:KeyboardEvent<HTMLDivElement>){
    if(event.nativeEvent.isComposing || event.defaultPrevented)return;
    if(event.key==='Escape'){
      event.preventDefault();
      event.stopPropagation();
      if(!busy)close();
    }
    if(event.key!=='Tab')return;
    const items=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('*'))
      .filter(el=>el.tabIndex>=0 && !el.matches(':disabled') && !el.closest('[hidden],[inert]') &&
        !(el instanceof HTMLInputElement && el.type==='hidden'));
    const firstItem=items[0],last=items.at(-1);
    if(!items.length){event.preventDefault();return;}
    if(event.shiftKey && document.activeElement===firstItem){event.preventDefault();last?.focus();}
    if(!event.shiftKey && document.activeElement===last){event.preventDefault();firstItem.focus();}
  }
  return {ref,onKeyDown};
}
