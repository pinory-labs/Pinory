import { Worker } from "node:worker_threads";

// Keep the dedicated worker self-contained when an App bundles the SDK.
// import.meta.url would point to the App bundle, whose entry must not run again.
const watcherSource = `
  const {watch}=require('node:fs');
  const {parentPort,workerData}=require('node:worker_threads');
  let timer;
  const changed=()=>{if(timer)return;timer=setTimeout(()=>{timer=undefined;parentPort.postMessage('changed');},75);};
  for(const path of workerData.paths){
    try{watch(path,{recursive:true},changed).on('error',error=>console.warn('[Pinory] App file watcher failed:',error.message));}
    catch(error){if(error.code!=='ENOENT')console.warn('[Pinory] App file watcher failed:',error.message);}
  }
`;

/** Recursive watch setup can synchronously scan a large or mounted tree.
 * Keep it off the App request thread, including while the watcher starts. */
export function watchAppFiles(paths, changed) {
  if (!paths.length) return () => {};
  const worker = new Worker(watcherSource, { eval: true, workerData: { paths } });
  worker.on("message", changed);
  worker.on("error", error => console.warn("[Pinory] App file watcher failed:", error.message));
  worker.unref();
  return () => { worker.removeAllListeners("message"); void worker.terminate(); };
}
