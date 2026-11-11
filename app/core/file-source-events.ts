import { EventEmitter } from 'node:events';
import { pathKey } from './path-utils.ts';
const events=new EventEmitter();
/** Source registration changes, not file-content updates. No remote I/O. */
export function notifyFileSourcesChanged(projectDirs: Iterable<string>) {
  for(const path of new Set([...projectDirs].map(pathKey)))events.emit('changed',path);
}
export function onFileSourcesChanged(listener:(projectPathKey:string)=>void) {
  events.on('changed',listener);return()=>{events.off('changed',listener);};
}
