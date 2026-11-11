import {App} from '@modelcontextprotocol/ext-apps';
import wasmLibrary from '../vendor/sha256.umd.min.js';
const app=new App({name:'pinory-wasm-worker-example',version:'1.0.0'},{},{autoResize:false});
const output=document.querySelector('output'),button=document.querySelector('button');
await app.connect();
const workerSource=wasmLibrary+`;onmessage=async({data})=>{try{postMessage({id:data.id,hash:await hashwasm.sha256(new Uint8Array(data.bytes)),wasm:typeof WebAssembly==='object'});}catch(error){postMessage({id:data.id,error:String(error)});}};`;
const url=URL.createObjectURL(new Blob([workerSource],{type:'text/javascript'}));
const worker=new Worker(url);URL.revokeObjectURL(url);
let next=0,pending=new Map();
worker.onmessage=({data})=>{const request=pending.get(data.id);if(!request)return;pending.delete(data.id);data.error?request.reject(Error(data.error)):request.resolve(data);};
worker.onerror=()=>{for(const request of pending.values())request.reject(Error('Worker 计算失败'));pending.clear();};
async function calculate(bytes){button.disabled=true;output.textContent='计算中…';try{const id=++next,result=await new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});worker.postMessage({id,bytes},[bytes]);});output.textContent=result.hash;output.dataset.worker='true';output.dataset.wasm=String(result.wasm);}catch(error){output.textContent=error.message;}finally{button.disabled=false;}}
document.querySelector('form').onsubmit=event=>{event.preventDefault();void calculate(new TextEncoder().encode(event.target.elements.text.value).buffer);};
document.querySelector('input').onchange=async event=>{const file=event.target.files[0];if(file)await calculate(await file.arrayBuffer());};
output.textContent='可以计算';
addEventListener('pagehide',()=>{worker.terminate();for(const request of pending.values())request.reject(Error('视图关闭'));pending.clear();void app.close();},{once:true});
