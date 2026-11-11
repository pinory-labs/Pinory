import {build} from 'esbuild';
import {mkdirSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
const root=import.meta.dirname;mkdirSync(join(root,'ui'),{recursive:true});
for(const file of ['index.html','style.css'])copyFileSync(join(root,'src',file),join(root,'ui',file));
await build({entryPoints:[join(root,'src/client.mjs')],outfile:join(root,'ui/client.js'),bundle:true,format:'esm',platform:'browser',target:'es2022',loader:{'.js':'js'},plugins:[{name:'vendored-wasm-source',setup(build){build.onLoad({filter:/sha256\.umd\.min\.js$/},async args=>({contents:await (await import('node:fs/promises')).readFile(args.path,'utf8'),loader:'text'}));}}]});
