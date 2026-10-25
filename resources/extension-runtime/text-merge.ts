/** Conservative three-way merge. Disjoint changed line ranges can be combined;
 * overlapping edits stay with the caller for comparison, never last-writer-wins. */
export function mergeText(base:string,local:string,remote:string):string|undefined {
  if(local===base)return remote;if(remote===base||local===remote)return local;
  const source=base.split('\n');
  const edit=(text:string)=>{const lines=text.split('\n');let start=0;while(start<source.length&&start<lines.length&&source[start]===lines[start])start++;let end=source.length,last=lines.length;while(end>start&&last>start&&source[end-1]===lines[last-1]){end--;last--;}return{start,end,lines:lines.slice(start,last)};};
  const a=edit(local),b=edit(remote);
  if(a.start===b.start&&a.end===b.end&&a.lines.join('\n')===b.lines.join('\n'))return local;
  if(a.start===b.start||!(a.end<=b.start||b.end<=a.start))return;
  const edits=[a,b].sort((x,y)=>y.start-x.start),result=[...source];for(const change of edits)result.splice(change.start,change.end-change.start,...change.lines);return result.join('\n');
}
