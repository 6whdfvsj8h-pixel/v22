import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createMockUserToken} from '@firebase/util';
import {Timestamp} from 'firebase/firestore';
export const database='projects/demo-spoolvault/databases/(default)',root=database+'/documents';
const child=spawn('java',['-Xmx768m','-cp','.:'+process.env.EMULATOR_JAR,'Engine'],{stdio:['pipe','pipe','inherit']});
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
if((await lines.next()).value!=='READY')throw Error('startup failed');
export function close(){child.stdin.end()}
let chain=Promise.resolve();
export function send(uid,method,data){
 const task=chain.then(async()=>{
 const token=createMockUserToken({sub:uid,email_verified:true},'demo-spoolvault');
 child.stdin.write(token+' '+method+' '+JSON.stringify(data)+'\n');
 const {value}=await lines.next();
 if(!value||value.startsWith('ERR'))throw Error(value||'closed');
 return JSON.parse(value);
 });chain=task.catch(()=>{});return task;
}
export const serverTimestamp=()=>Symbol.for('timestamp');
const encode=x=>x===null?{nullValue:null}:x instanceof Timestamp?{timestampValue:{seconds:x.seconds,nanos:x.nanoseconds}}:typeof x==='boolean'?{booleanValue:x}:typeof x==='string'?{stringValue:x}:typeof x==='number'?Number.isInteger(x)?{integerValue:x}:{doubleValue:x}:(()=>{throw Error('unknown field '+JSON.stringify(x))})();
const decode=x=>'timestampValue' in x?new Timestamp(Date.parse(x.timestampValue)/1000|0,Number((x.timestampValue.split('.')[1]||'').replace('Z','').padEnd(9,'0'))):'integerValue' in x?Number(x.integerValue):'nullValue' in x?null:Object.values(x)[0];
const snapshot=(d,name=d.name)=>({id:name.split('/').pop(),exists:()=>!!d,data:()=>d?Object.fromEntries(Object.entries(d.fields).map(([k,v])=>[k,decode(v)])):undefined,metadata:{fromCache:false,hasPendingWrites:false}});
export function client(uid){
const rpc=(m,d)=>send(uid,m,d);
const get=async(name,transaction)=>{try{return snapshot(await rpc('get',{name,transaction}))}catch(e){if(e.message.includes(') not found.'))return snapshot(null,name);throw e}};
function batch(transaction){
 const writes=[];
 function write(name,data,update){
 const fields={},updateTransforms=[];
 for(const [fieldPath,v] of Object.entries(data)){
 if(v===serverTimestamp())updateTransforms.push({fieldPath,setToServerValue:'REQUEST_TIME'});
 else if(v instanceof Timestamp)fields[fieldPath]={timestampValue:new Date(v.seconds*1000).toISOString().slice(0,19)+'.'+String(v.nanoseconds).padStart(9,'0')+'Z'};
 else fields[fieldPath]=encode(v);
 }
 writes.push({update:{name,fields},updateTransforms,...(update?{updateMask:{fieldPaths:Object.keys(fields)},currentDocument:{exists:true}}:{})});
 }
 return {get:name=>get(name,transaction),set:(n,d)=>write(n,d,false),update:(n,d)=>write(n,d,true),delete:n=>writes.push({delete:n}),commit:async()=>{console.log('commit',writes.length);return rpc('commit',{database,transaction,writes})}};
}
return {serverTimestamp,doc:(_,c,id)=>root+'/'+c+'/'+id,collection:(_,c)=>c,where:(fieldPath,op,value)=>{if(op!=='==')throw Error(op);return {fieldFilter:{field:{fieldPath},op:'EQUAL',value:encode(value)}}},query:(collectionId,where)=>({parent:root,structuredQuery:{from:[{collectionId}],where}}),getDocFromServer:name=>get(name),getDocsFromServer:async q=>{const docs=(await rpc('query',q)).map(d=>snapshot(d));return {docs,empty:!docs.length,size:docs.length,metadata:{fromCache:false,hasPendingWrites:false}}},writeBatch:()=>batch(),runTransaction:async(_,fn)=>{
const {transaction}=await rpc('begin',{database});const tx=batch(transaction);try{const ret=await fn(tx);await tx.commit();return ret}catch(e){await rpc('rollback',{database,transaction}).catch(()=>{});throw e}
}};
}
