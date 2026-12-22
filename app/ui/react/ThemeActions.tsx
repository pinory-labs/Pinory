import { useRef, useState } from "react";
import type { ThemeWorkspace } from "./theme-workspace";
import { useUiText } from "../app/interface-messages";
import { HostApprovalDialog } from "./HostApprovalDialog";
import { SessionTransferActions } from "./SessionTransferMenu";
import { HomeScreenDialog } from "./HomeScreenGuide";

type Prompt = { title:string; detail:string; confirm:string; folder?:boolean; project?:boolean; destructive?:boolean; transfer?:{blank:boolean} };
type Answer = { name?:string; path?:string; deleteData?:boolean; file?:File; format?:"html"|"jsonl" };

export class ThemeActionCancelled extends Error {}

/** Only the host may collect a path, choose the deletion policy or confirm an irreversible action. */
export function useThemeActions() {
  const text = useUiText();
  const [prompt,setPrompt] = useState<Prompt>();
  const [guide,setGuide] = useState(false);
  const workspace = useRef<ThemeWorkspace>(undefined);
  const pending = useRef<((answer?:Answer)=>void) | undefined>(undefined);
  const finish = (answer?:Answer) => {
    const resolve = pending.current;
    pending.current = undefined;
    setPrompt(undefined);
    resolve?.(answer);
  };
  const ask = (value:Prompt) => new Promise<Answer>((resolve,reject)=>{
    if (pending.current) return reject(new ThemeActionCancelled());
    pending.current=answer=>answer ? resolve(answer) : reject(new ThemeActionCancelled());
    setPrompt(value);
  });
  const cancel = () => { setGuide(false); finish(); };
  const dialog = guide ? <HomeScreenDialog close={cancel}/> : prompt && <HostApprovalDialog label={prompt.title} onLater={cancel}>
    <form className="theme-action" onSubmit={event=>{
      event.preventDefault();
      const data=new FormData(event.currentTarget);
      finish({name:String(data.get("name")??"").trim(),path:String(data.get("path")??"").trim()});
    }}>
      <h2>{prompt.title}</h2>
      {prompt.detail && <p>{prompt.detail}</p>}
      {prompt.transfer && <SessionTransferActions blank={prompt.transfer.blank} onExport={format=>finish({format})}
        onImport={file=>finish({file})} close={()=>{}}/>}
      {prompt.folder && <>
        <label>{text("projectName")}<input data-approval-initial-focus name="name" required maxLength={100}/></label>
        <label>{text("workingDirectoryPath")}<input name="path" required/></label>
      </>}
      <footer>
        <button type="button" data-approval-initial-focus={!prompt.folder || undefined} onClick={cancel}>{text("cancel")}</button>
        {prompt.project && <button type="button" className="manager-danger" onClick={()=>finish({deleteData:true})}>{text("deleteProjectData")}</button>}
        {!prompt.transfer && <button type="submit" className={prompt.destructive?"manager-danger":"primary"}>{prompt.confirm}</button>}
      </footer>
    </form>
  </HostApprovalDialog>;
  return { ask, dialog, pending, workspace, cancel, guide, homeScreen:()=>setGuide(true) };
}
