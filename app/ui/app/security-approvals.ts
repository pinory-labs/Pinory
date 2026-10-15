import { onBeforeUnmount, onMounted, ref, watch, type InjectionKey, type Ref } from "vue";

export type Resource = { kind: string; [key: string]: unknown };
export type Principal = { sessionId?: string; taskId?: string; projectId?: string; pluginId?: string; appId?: string; mcpServerId?: string; chain?: Array<{ label?: string; id: string; kind: string }> };
export type RequestSummary = { capability: string; operation: string; resource?: Resource; principal: Principal; source?: string; reason?: string; summary?: string };
export type Approval = { id: string; request: RequestSummary; createdAt: string; expiresAt: string | null; decisionReason?: string };
export type Grant = { id: string; capability: string; category?: string; owner?: { kind: string; id: string; label?: string }; effect?: "allow" | "deny"; scope: string; principalId?: string; sessionId?: string; taskId?: string; resourcePattern?: string; operation?: string; createdAt: string; expiresAt?: string; revokedAt?: string };
export type Scope = { value: "once" | "session" | "task" | "project"; label: string; description: string };
export const securityApprovalsKey: InjectionKey<ReturnType<typeof useSecurityApprovals>> = Symbol("security-approvals");

// One owner in App. Chat and settings consume the same queue, never their own timers.
export function useSecurityApprovals(project: Ref<string>, enabled: Ref<boolean>, grantView: Ref<boolean>, active: Ref<boolean>) {
  const approvals = ref<Approval[]>([]), grants = ref<Grant[]>([]);
  const loading = ref(false), busyId = ref(""), error = ref("");
  let timer: number | undefined, controller: AbortController | undefined;
  let revision = 0, stopped = false;
  let queuedGrants = false;
  function canRefresh() { return !stopped && enabled.value && Boolean(project.value) && document.visibilityState === "visible"; }
  function schedule() {
    window.clearTimeout(timer);
    if (canRefresh()) timer = window.setTimeout(async () => { await refresh(); schedule(); }, active.value || approvals.value.length ? 1200 : 4000);
  }
  async function refresh(includeGrants = false) {
    if (!canRefresh()) return;
    if (controller) { queuedGrants ||= includeGrants; return; }
    const projectId = project.value, version = revision, requestController = new AbortController();
    controller = requestController;
    loading.value = approvals.value.length === 0;
    try {
      const query = `?projectId=${encodeURIComponent(projectId)}`;
      const [pending, allowed] = await Promise.all([
        fetch(`/api/security/approvals${query}`, { signal: requestController.signal }),
        includeGrants ? fetch(`/api/security/grants${query}`, { signal: requestController.signal }) : null
      ]);
      if (!pending.ok || allowed && !allowed.ok) throw new Error("暂时无法刷新待确认操作");
      const pendingData = await pending.json() as { approvals?: Approval[] };
      const grantData = allowed ? await allowed.json() as { grants?: Grant[] } : null;
      if (version !== revision || stopped) return;
      approvals.value = (pendingData.approvals ?? []).filter(item => !item.expiresAt || Date.parse(item.expiresAt) > Date.now());
      if (grantData) grants.value = (grantData.grants ?? []).filter(item => !item.revokedAt && (!item.expiresAt || Date.parse(item.expiresAt) > Date.now()));
      error.value = "";
    } catch (cause) {
      if (version === revision && !requestController.signal.aborted && !stopped) error.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (controller === requestController) {
        controller = undefined; loading.value = false;
        if (queuedGrants) { queuedGrants = false; void refresh(true); }
        else schedule();
      }
    }
  }
  async function mutate(url: string, options: RequestInit, id: string) {
    if (!enabled.value || busyId.value) return;
    let version = revision;
    busyId.value = id; error.value = "";
    try {
      const response = await fetch(url, options);
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
      if (version !== revision) return;
      // A pre-decision GET must not resurrect a card after successful approval.
      revision++; version = revision; controller?.abort(); controller = undefined; queuedGrants = false;
      approvals.value = approvals.value.filter(item => item.id !== id);
      await refresh(grantView.value);
    } catch (cause) {
      if (version === revision) error.value = cause instanceof Error ? cause.message : String(cause);
    } finally { if (version === revision) busyId.value = ""; }
  }
  async function decide(item: Approval, action: "approve" | "deny", scope?: Scope["value"]) {
    if (item.expiresAt && Date.parse(item.expiresAt) <= Date.now()) { await refresh(); return; }
    await mutate(`/api/security/approvals/${encodeURIComponent(item.id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId: project.value, action, scope }) }, item.id);
  }
  async function revoke(ids: string[]) {
    if (!ids.length) return;
    await mutate("/api/security/grants/revoke", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId: project.value, ids }) }, ids[0]);
  }
  function reset() {
    revision++; controller?.abort(); controller = undefined; queuedGrants = false;
    approvals.value = []; grants.value = []; busyId.value = ""; error.value = ""; loading.value = false;
    window.clearTimeout(timer);
    void refresh(grantView.value).finally(schedule);
  }
  function visibilityChanged() {
    if (document.visibilityState === "visible") void refresh(grantView.value).finally(schedule);
    else { window.clearTimeout(timer); controller?.abort(); }
  }
  watch([project, enabled], reset);
  watch(grantView, visible => { if (visible) void refresh(true); });
  watch(active, () => { void refresh().finally(schedule); });
  onMounted(() => { document.addEventListener("visibilitychange", visibilityChanged); void refresh(grantView.value).finally(schedule); });
  onBeforeUnmount(() => { stopped = true; revision++; controller?.abort(); window.clearTimeout(timer); document.removeEventListener("visibilitychange", visibilityChanged); });
  return { approvals, grants, loading, busyId, error, refresh, decide, revoke };
}
