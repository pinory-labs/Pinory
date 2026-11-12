import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { CollaborationController, type CollaborationContext } from "../app/collaboration-controller";
import { CollaborationActivityContext } from "./collaboration-activity-context";
import "./collaboration-activity.css";

export function CollaborationActivityProvider(props: CollaborationContext & { agents: readonly { id: string; name: string }[]; children: ReactNode }) {
  const [controller] = useState(() => new CollaborationController());
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  useEffect(() => {
    controller.start();
    const visibility = () => controller.setVisible(!document.hidden);
    visibility(); document.addEventListener("visibilitychange", visibility);
    return () => { document.removeEventListener("visibilitychange", visibility); controller.stop(); };
  }, [controller]);
  useEffect(() => controller.setContext(props), [controller, props.projectId, props.agentId, props.sessionId, props.hasActivities, props.agentRunning]);
  return <CollaborationActivityContext.Provider value={{ ...state, agents: props.agents, agentId: props.agentId, sessionId: props.sessionId,
    load: controller.openActivity, close: controller.closeDetail, cancel: controller.cancel }}>{props.children}</CollaborationActivityContext.Provider>;
}
