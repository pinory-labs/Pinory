import { currentInterfaceText } from "./interface-messages.ts";
import { makeAutoObservable, runInAction } from "mobx";
import type { ProjectAgent, WorkspaceShellPolicy } from "../../shared/agents.ts";
import type { Session } from "./types";

export type AgentSettingsTab = "identity" | "model" | "extensions" | "rules";
export type AgentSettingsTarget = { id: string; tab: AgentSettingsTab };

export class AgentWorkspaceController {
  agents: ProjectAgent[] = [];
  activeId = "";
  projectId = "";
  shellPolicy: WorkspaceShellPolicy = { deploymentKind: "personal-local", projectNavigation: "local-picker" };
  draft: ProjectAgent | null = null;
  savedDraft = "";
  settingsTab: AgentSettingsTab = "identity";
  loading = false;
  saving = false;
  error = "";
  private revision = 0;
  private livePolicy = false;
  private readonly request: typeof fetch;
  private readonly activate: (id: string, session?: string | null) => Promise<void>;
  constructor(request: typeof fetch, activate: (id: string, session?: string | null) => Promise<void>) {
    this.request = request; this.activate = activate;
    makeAutoObservable<this, "request" | "activate">(this, { request: false, activate: false }, { autoBind: true });
  }
  get active(): ProjectAgent | undefined { return this.agents.find(agent => agent.id === this.activeId); }
  get dirty(): boolean { return Boolean(this.draft && JSON.stringify(this.draft) !== this.savedDraft); }
  watchShellPolicy(): () => void {
    const events = new EventSource("/api/workspace-policy/events");
    events.onmessage = ({ data }) => {
      const policy = JSON.parse(data) as WorkspaceShellPolicy;
      runInAction(() => {
        this.livePolicy = true;
        this.shellPolicy = policy;
      });
    };
    events.onerror = () => runInAction(() => { this.livePolicy = false; });
    return () => {
      events.close();
      runInAction(() => { this.livePolicy = false; });
    };
  }
  private async api(path = "", method = "GET", body?: unknown): Promise<any> {
    const response = await this.request(`/api/agents${path}?projectId=${encodeURIComponent(this.projectId)}`, {
      method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
    return value;
  }
  adopt(projectId: string, agents: ProjectAgent[], activeId?: string, policy?: WorkspaceShellPolicy): void {
    this.revision++;
    this.projectId = projectId; this.agents = agents;
    this.activeId = agents.some(agent => agent.id === activeId) ? activeId! : agents.find(agent => agent.isDefault)?.id ?? agents[0]?.id ?? "";
    if (policy && !this.livePolicy) this.shellPolicy = policy;
    this.draft = null; this.savedDraft = ""; this.error = "";
    this.loading = false; this.saving = false;
  }
  async load(projectId: string): Promise<void> {
    const revision = ++this.revision;
    this.projectId = projectId; this.agents = []; this.activeId = ""; this.draft = null; this.error = "";
    if (!projectId) { this.loading = false; return; }
    this.loading = true;
    try {
      const value = await this.api();
      if (revision !== this.revision) return;
      let remembered: string | null = null;
      try { remembered = localStorage.getItem(`pinory.agent.${projectId}`); } catch { /* Storage is optional. */ }
      this.adopt(projectId, value.agents, remembered ?? undefined, value.shellPolicy);
    } catch (error) { if (revision === this.revision) this.error = String(error); throw error; }
    finally { if (revision === this.revision) this.loading = false; }
  }
  async readSessions(id: string, signal?: AbortSignal): Promise<Session[]> {
    const params = new URLSearchParams({ projectId: this.projectId, agentId: id });
    const response = await this.request(`/api/sessions?${params}`, { signal });
    if (!response.ok) throw new Error(currentInterfaceText()("readSessionsFailed"));
    return (await response.json() as { sessions: Session[] }).sessions;
  }
  async select(id: string, session?: string | null): Promise<void> {
    if (id !== this.activeId && this.agents.some(agent => agent.id === id)) await this.activate(id, session);
  }
  remember(id: string): void {
    this.activeId = id;
    try { localStorage.setItem(`pinory.agent.${this.projectId}`, id); } catch { /* Storage is optional. */ }
  }
  async create(name: string, description: string): Promise<void> {
    const project = this.projectId, value = await this.api("", "POST", { name, description });
    if (project !== this.projectId) return;
    this.agents = value.agents;
    await this.select(value.agent.id);
  }
  async rename(id: string, name: string): Promise<void> {
    const project = this.projectId, value = await this.api(`/${encodeURIComponent(id)}`, "PATCH", { name });
    if (project === this.projectId) this.agents = value.agents;
  }
  async remove(id: string): Promise<void> {
    const project = this.projectId, value = await this.api(`/${encodeURIComponent(id)}`, "DELETE");
    if (project !== this.projectId) return;
    this.agents = value.agents;
    if (id === this.activeId) await this.activate(this.agents.find(agent => agent.isDefault)?.id ?? this.agents[0].id);
    if (this.draft?.id === id) { this.draft = null; this.savedDraft = ""; }
  }
  async edit(id: string): Promise<void> {
    const project = this.projectId, revision = ++this.revision;
    this.loading = true; this.error = "";
    try {
      const value = await this.api(`/${encodeURIComponent(id)}`);
      if (project !== this.projectId || revision !== this.revision) return;
      runInAction(() => { this.draft = value.agent; this.savedDraft = JSON.stringify(value.agent); });
    } catch (error) { if (revision === this.revision) this.error = String(error); }
    finally { if (revision === this.revision) this.loading = false; }
  }
  discard(): void { this.draft = this.savedDraft ? JSON.parse(this.savedDraft) : null; }
  async save(): Promise<boolean> {
    if (this.saving) return false;
    if (!this.draft || !this.dirty) return true;
    const project = this.projectId, revision = this.revision, draft = structuredClone(JSON.parse(JSON.stringify(this.draft)));
    this.saving = true; this.error = "";
    try {
      const value = await this.api(`/${encodeURIComponent(draft.id)}`, "PATCH", draft);
      if (project === this.projectId && revision === this.revision && this.draft?.id === draft.id) { this.agents = value.agents; this.draft = value.agent; this.savedDraft = JSON.stringify(value.agent); }
      return true;
    } catch (error) { if (project === this.projectId) this.error = String(error); return false; }
    finally { if (project === this.projectId && revision === this.revision) this.saving = false; }
  }
}
