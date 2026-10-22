// Test-only observer: never imported by product code or packaged extensions.
import { registerHooks } from 'node:module';
import { parentPort } from 'node:worker_threads';
import { Server } from 'node:http';

const modules = new Set(), servers = new Set();
registerHooks({ load(url, context, next) { modules.add(url); return next(url, context); } });
const listen = Server.prototype.listen;
Server.prototype.listen = function (...args) { servers.add(this); return Reflect.apply(listen, this, args); };
parentPort.on('message', message => {
  if (message === 'inspect-loading') parentPort.postMessage({ modules: [...modules], listeners: [...servers].filter(server => server.listening).length });
});
