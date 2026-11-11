import { opendir, lstat, stat, realpath, open, writeFile, mkdir, rename, rmdir, unlink } from 'node:fs/promises';
import type { Dir } from 'node:fs';
import { resolve, relative, dirname, basename, isAbsolute, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceFileRequest } from '../../../resources/extension-runtime/workspace-contract.ts';

// Managed JSON must also fit the extension's bounded 4 MiB RPC frame, including
// worst-case JSON escaping. Larger files use the native mount, not this channel.
const maximumBytes=512*1024;
const operations={createFile:false,upload:false,search:false,recursiveDelete:false} as const;
const version=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
type Page={owner:string;root:string;path:string;hidden:boolean;directory:Dir;timer?:ReturnType<typeof setTimeout>};
/** Native operations in the trusted system adapter. Core supplies an accepted,
 * revision-bound mount; this module knows neither accounts nor network protocols.
 * Only a bounded page is read. No filesystem I/O runs in the Core process. */
export class MountedFileOperations {
  private readonly pages=new Map<string,Page>();
  private active=0;
  async release(owner:string){for(const [key,page]of this.pages)if(page.owner===owner)await this.closePage(key);}
  private async closePage(key:string){const page=this.pages.get(key);if(!page)return;this.pages.delete(key);clearTimeout(page.timer);await page.directory.close().catch(()=>{});}
  async request(owner:string,root:string,access:'read'|'edit',input:WorkspaceFileRequest,signal:AbortSignal):Promise<any>{
    signal.throwIfAborted();
    if(this.active>=8)throw new Error('共享文件操作繁忙，请稍后重试');
    this.active++;
    try{return await this.perform(owner,root,access,input,signal);}finally{this.active--;}
  }
  private async perform(owner:string,root:string,access:'read'|'edit',input:WorkspaceFileRequest,signal:AbortSignal):Promise<any>{
    const writable=['commit','mkdir','move','delete'].includes(input.action);
    if(writable&&access!=='edit')throw new Error('共享目录只读');
    const lexical=(value:string)=>{
      if(typeof value!=='string'||/[\\\x00-\x1f]/.test(value)||isAbsolute(value)||value.split('/').some(part=>['..','.pi','.git'].includes(part.toLowerCase())))throw new Error('共享路径无效');
      const path=resolve(root,value),rest=relative(root,path);if(rest==='..'||rest.startsWith('../')||isAbsolute(rest))throw new Error('路径超出共享目录');return path;
    };
    const inside=(value:string)=>{const rest=relative(root,value);return rest!=='..'&&!rest.startsWith('../')&&!isAbsolute(rest);};
    const safe=async(value:string,missing=false)=>{
      const path=lexical(value);
      let actual:string;try{actual=await realpath(path);}catch(e){if(!missing||(e as NodeJS.ErrnoException).code!=='ENOENT')throw e;actual=join(await realpath(dirname(path)),basename(path));}
      if(!inside(actual))throw new Error('链接超出共享目录');signal.throwIfAborted();return path;
    };
    const ref=(path:string)=>relative(root,path).replaceAll('\\','/');
    const hints=(path:string)=>({canWrite:access==='edit',canDelete:access==='edit'&&path!==root});
    const inspect=async(path:string)=>{const s=await stat(path);return {path:ref(path),name:basename(path),directory:s.isDirectory(),size:s.size,modifiedAt:s.mtime.toISOString(),...hints(path)};};
    const bytes=async(path:string)=>{const file=await open(path,'r');try{const s=await file.stat();if(!s.isFile()||s.size>maximumBytes)throw new Error('此来源受管预览/编辑限512 KiB；更大文件请使用原生目录工具');const buffer=Buffer.alloc(Math.min(maximumBytes+1,s.size+1));let length=0;while(length<buffer.length){signal.throwIfAborted();const part=await file.read(buffer,length,buffer.length-length,length);if(!part.bytesRead)break;length+=part.bytesRead;}if(length>s.size||length>maximumBytes)throw new Error('文件在读取时增长，请重新打开');return buffer.subarray(0,length);}finally{await file.close();}};
    if(input.action==='inspect'){
      const paths=input.paths??[input.path??''];if(!Array.isArray(paths)||paths.length>500)throw new Error('文件列表无效');
      const entries=[];for(const value of paths){signal.throwIfAborted();try{const path=await safe(value,true);entries.push({path:value,canRead:true,...hints(path)});}catch(error){if(signal.aborted)throw error;entries.push({path:value,canRead:false,canWrite:false,canDelete:false});}}return {entries};
    }
    const path=await safe(input.path??'',input.action==='commit'||input.action==='mkdir');
    if(input.action==='stat')return inspect(path);
    if(input.action==='read'||input.action==='readBinary'){const content=await bytes(path);return {path:ref(path),name:basename(path),size:content.length,version:version(content),...(input.action==='read'?{text:content.toString('utf8')}:{contentBase64:content.toString('base64')})};}
    if(input.action==='list'){
      const hidden=input.showHidden===true,limit=input.limit??200;if(!Number.isSafeInteger(limit)||limit<1||limit>500)throw new Error('目录分页无效');
      let page:Page;
      if(input.cursor!==undefined){const previous=this.pages.get(input.cursor);if(!previous||previous.owner!==owner||previous.root!==root||previous.path!==path||previous.hidden!==hidden)throw new Error('目录游标已失效，请重新打开');page=previous;this.pages.delete(input.cursor);clearTimeout(page.timer);}
      else{if(this.pages.size>=32)await this.closePage(this.pages.keys().next().value!);page={owner,root,path,hidden,directory:await opendir(path)};}
      try{
        const entries=[];let ended=false,scanned=0;
        while(entries.length<limit&&scanned<limit*4){signal.throwIfAborted();const entry=await page.directory.read();if(!entry){ended=true;break;}scanned++;
          if(['.pi','.git'].includes(entry.name.toLowerCase())||!hidden&&entry.name.startsWith('.'))continue;
          try{const child=await safe(ref(join(path,entry.name)));entries.push(await inspect(child));}catch(error){if(signal.aborted)throw error;}
        }
        let nextCursor:string|undefined;
        if(ended)await page.directory.close();else{nextCursor=randomUUID();this.pages.set(nextCursor,page);page.timer=setTimeout(()=>{void this.closePage(nextCursor!);},20_000);page.timer.unref();}
        return {path:ref(path),...hints(path),operations,entries,...(nextCursor?{nextCursor}:{})};
      }catch(error){await page.directory.close().catch(()=>{});throw error;}
    }
    if(input.action==='commit'){
      if((input.text===undefined)===(input.contentBase64===undefined)||input.text!==undefined&&typeof input.text!=='string'||input.contentBase64!==undefined&&typeof input.contentBase64!=='string')throw new Error('文件内容无效');
      const raw=input.text??input.contentBase64!;if(raw.length>maximumBytes*2)throw new Error('此来源受管编辑限512 KiB');
      const content=Buffer.from(raw,input.text!==undefined?'utf8':'base64');if(content.length>maximumBytes)throw new Error('此来源受管编辑限512 KiB');
      let before:string|undefined;try{before=version(await bytes(path));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
      if(before!==undefined&&input.expectedVersion===undefined||input.expectedVersion!==undefined&&input.expectedVersion!==before)throw new Error('文件已被修改或未提供版本，请重新打开');
      // A generic WebDAV FUSE rename cannot atomically create without replacing
      // a concurrent original. Do not claim the stronger local create contract.
      if(before===undefined)throw Object.assign(new Error('此来源暂不支持受管新建文件，请使用原生目录工具'),{code:'SOURCE_UNSUPPORTED'});
      const temp=join(dirname(path),'.pinory-write-'+randomUUID());
      try{await writeFile(temp,content,{flag:'wx',mode:0o600});signal.throwIfAborted();
        if(input.expectedVersion!==undefined&&version(await bytes(path))!==input.expectedVersion)throw new Error('文件已被修改，请重新打开');
        await rename(temp,path);return {status:'saved',path:ref(path),version:version(content)};
      }finally{try{await unlink(temp);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw new Error('临时写入文件清理失败：'+temp,{cause:error});}}
    }
    if(input.action==='mkdir'){await mkdir(path);return {path:ref(path)};}
    if(input.action==='delete'){const paths=input.paths??[input.path??''];if(!paths.length||paths.length>100)throw new Error('删除列表无效');
      for(const value of paths){const target=await safe(value);if(target===root)throw new Error('不能删除共享根目录');signal.throwIfAborted();const s=await lstat(target);if(s.isDirectory())await rmdir(target);else await unlink(target);}return {status:'deleted'};}
    if(input.action==='move'){
      const sources=input.paths??[input.path??''];if(!sources.length||sources.length>100||typeof input.destination!=='string')throw new Error('移动请求无效');
      const destination=await safe(input.destination);if(!(await stat(destination)).isDirectory())throw new Error('目标不是文件夹');
      for(const value of sources){const source=await safe(value);if(source===root)throw new Error('不能移动共享根目录');
        const name=input.name??basename(source);if(!name||/[\/\x00-\x1f]/.test(name)||['.','..','.pi','.git'].includes(name.toLowerCase()))throw new Error('文件名称无效');
        const target=await safe(ref(join(destination,name)),true);try{await lstat(target);throw new Error('目标已存在');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
        signal.throwIfAborted();await rename(source,target);
      }return{status:'moved'};
    }
    if(input.action==='search')throw Object.assign(new Error('此来源暂不支持远端递归搜索'),{code:'SOURCE_UNSUPPORTED'});
    throw new Error('不支持的共享文件操作');
  }
}
