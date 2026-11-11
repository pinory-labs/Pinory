import {build} from 'esbuild';import {mkdirSync,copyFileSync} from 'node:fs';import {join} from 'node:path';
const root=import.meta.dirname,source=process.argv.includes('--standalone')?'standalone':'src',output=process.argv.includes('--standalone')?'standalone-dist':'ui';
mkdirSync(join(root,output),{recursive:true});copyFileSync(join(root,source,'index.html'),join(root,output,'index.html'));
await build({entryPoints:{client:join(root,source,'main.tsx')},outdir:join(root,output),bundle:true,splitting:true,format:'esm',platform:'browser',target:'es2022',minify:true,define:{'process.env.NODE_ENV':'"production"'}});
