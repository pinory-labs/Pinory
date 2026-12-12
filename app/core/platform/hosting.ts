import { controlPlane } from "../control-plane/index.ts";
import { setProjectDeadline } from "../project-execution-gate.ts";

type Term = { projectId:string; until:string };
type RecordState = { path:string; deadline:number; stopped:boolean; closing?:Promise<void> };
const terms = new Map<string,RecordState>();
let timer:ReturnType<typeof setTimeout>|undefined;

/** This timer remains active when the account server cannot be reached. */
function schedule() {
  clearTimeout(timer);
  let next=Infinity;
  for(const [id,record] of terms) {
    if(record.closing)continue;
    if(record.deadline>Date.now()) {
      next=Math.min(next,record.deadline);
      if(record.stopped) {
        record.stopped=false;
        void import("../extension-service-supervisor.ts").then(({scheduleProjectPluginServicesReconcile})=>{
          const project=controlPlane().projects.find(id);
          if(project && record.deadline>Date.now())scheduleProjectPluginServicesReconcile([project],"reload");
        }).catch(error=>console.warn("Project resume failed",error));
      }
    } else if(!record.stopped && record.deadline!==0) {
      record.closing=import("../execution-lifecycle.ts").then(async({stopHostedProject})=>{
        await stopHostedProject(record.path);
        record.stopped=true;
      }).catch(error=>{
        console.warn("Project suspension failed; will retry",error);
        return new Promise<void>(resolve=>setTimeout(resolve,15000).unref());
      }).finally(()=>{record.closing=undefined;schedule();});
    }
  }
  if(Number.isFinite(next))timer=setTimeout(schedule,Math.min(2**31-1,Math.max(1,next-Date.now()))).unref();
}

function remember(id:string,path:string,deadline:number) {
  const existing=terms.get(id);
  if(existing)existing.deadline=deadline;
  else terms.set(id,{path,deadline,stopped:false});
  setProjectDeadline(path,deadline);
}

export function restoreHosting() {
  const plane=controlPlane();
  for(const row of plane.database.sql.prepare("SELECT project_id,deadline FROM project_hosting").all()) {
    const id=String(row.project_id),project=plane.projects.find(id);
    if(project)remember(id,project.path,Number(row.deadline));
  }
  schedule();
}

export function syncHosting(updates:Term[]) {
  const changes=updates.map(({projectId,until})=>({id:projectId,deadline:Date.parse(until)}))
    .filter(({id,deadline})=>terms.get(id)?.deadline!==deadline);
  if(!changes.length)return;
  const plane=controlPlane();
  const saved=plane.database.transaction(()=>{
    const update=plane.database.sql.prepare("UPDATE project_hosting SET deadline=? WHERE project_id=?");
    return changes.flatMap(({id,deadline})=>{
      const project=plane.projects.find(id);
      // A remote control response must never enroll a local project.
      if(!project || !update.run(deadline,id).changes)return [];
      return [{id,path:project.path,deadline}];
    });
  });
  for(const row of saved)remember(row.id,row.path,row.deadline);
  schedule();
}
