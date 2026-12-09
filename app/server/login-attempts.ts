// Bound password hashing work as well as failures. A rejected attempt never
// extends a cooldown; a successful check clears only its own source.
type Entry = { failures: number; until: number; seen: number; busy: boolean };
export class LoginAttempts {
  private entries = new Map<string,Entry>();
  private active = 0;
  private revision='';
  private readonly clock:()=>number;
  constructor(clock = Date.now) {this.clock=clock;}
  begin(source: string,revision=''): number | ((failed?: boolean) => void) {
    if(this.revision!==revision){this.revision=revision;this.entries.clear();}
    const now = this.clock();
    let entry = this.entries.get(source);
    if (entry?.busy || this.active >= 4) return 1;
    if (entry && entry.until > now) return Math.ceil((entry.until-now)/1000);
    if (!entry || now-entry.seen >= 15*60_000) {
      if (!entry && this.entries.size >= 4096) {
        for (const [key,value] of this.entries) if (!value.busy && now-value.seen >= 15*60_000) this.entries.delete(key);
        if(this.entries.size>=4096)return 1;
      }
      entry={failures:0,until:0,seen:now,busy:false};this.entries.set(source,entry);
    }
    const current=entry;current.busy=true;this.active++;
    return failed=>{
      if(!current.busy)return;current.busy=false;this.active--;
      if(this.entries.get(source)!==current)return;
      if(failed===undefined){if(!current.failures)this.entries.delete(source);return;}
      if(!failed){this.entries.delete(source);return;}
      current.seen=this.clock();current.failures++;
      if(current.failures>=3)current.until=current.seen+1000*Math.min(300,5*2**Math.min(6,current.failures-3));
    };
  }
}
