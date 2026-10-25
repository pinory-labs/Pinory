import { onBeforeUnmount, onMounted, ref, watch, type InjectionKey, type Ref } from "vue";
import { extensionPermission } from "../../shared/permission-settings";
import { notifyPermissionChange } from "./permission-changes";

export type Resource = { kind: string; [key: string]: unknown };
export type Principal = { sessionId?: string; taskId?: string; projectId?: string; pluginId?: string; appId?: string; mcpServerId?: string; chain?: Array<{ label?: string; id: string; kind: string }> };
export type RequestSummary = { capability: string; operation: string; resource?: Resource; principal: Principal; source?: string; reason?: string; summary?: string };
export type Approval = { id: string; request: RequestSummary; createdAt: string; expiresAt: string | null; decisionReason?: string; deferred?: boolean };
export type Grant = { id: string; capability: string; category?: string; owner?: { kind: string; id: string; label?: string }; effect?: "allow" | "deny"; scope: string; principalId?: string; sessionId?: string; taskId?: string; resourcePattern?: string; operation?: string; createdAt: string; expiresAt?: string; revokedAt?: string };
export type Scope = { value: "once" | "session" | "task" | "project"; label: string; description: string };
const APPROVAL_EXPIRY_NOTICE_MS = 8_000;
export const securityApprovalsKey: InjectionKey<ReturnType<typeof useSecurityApprovals>> = Symbol("security-approvals");

// One owner in App. Chat and settings consume the same queue, never their own timers.
export function useSecurityApprovals(project: Ref<string>, enabled: Ref<boolean>, grantView: Ref<boolean>, active: Ref<boolean>) {
  const approvals = ref<Approval[]>([]), grants = ref<Grant[]>([]);
  const loading = ref(false), busyId = ref(""), error = ref(""), notice = ref("");
  let timer: number | undefined, controller: AbortController | undefined;
  let noticeTimer: number | undefined;
  let revision = 0, stopped = false;
  let queuedGrants = false;
  const resolvedIds = new Set<string>();
  const notifiedExpiryIds = new Set<string>();
  function showExpiryNotice() {
    notice.value = "审批已过期，操作未执行。请重新发起。";
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => { notice.value = ""; }, APPROVAL_EXPIRY_NOTICE_MS);
  }
  function dismissNotice() {
    window.clearTimeout(noticeTimer);
    noticeTimer = undefined;
    notice.value = "";
  }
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
      const now = Date.now();
      const nextApprovals = pendingData.approvals ?? [];
      const nextIds = new Set(nextApprovals.map(item => item.id));
      let foundExpired = false;
      for (const item of nextApprovals) {
        if (item.expiresAt && Date.parse(item.expiresAt) <= now && !resolvedIds.has(item.id) && !notifiedExpiryIds.has(item.id)) {
          notifiedExpiryIds.add(item.id);
          foundExpired = true;
        }
      }
      for (const item of approvals.value) {
        if (item.expiresAt && Date.parse(item.expiresAt) <= now && !nextIds.has(item.id) && !resolvedIds.has(item.id) && !notifiedExpiryIds.has(item.id)) {
          notifiedExpiryIds.add(item.id);
          foundExpired = true;
        }
      }
      if (foundExpired) showExpiryNotice();
      approvals.value = nextApprovals.filter(item => !item.expiresAt || Date.parse(item.expiresAt) > now);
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
      resolvedIds.add(id);
      approvals.value = approvals.value.filter(item => item.id !== id);
      notifyPermissionChange(project.value);
      await refresh(grantView.value);
    } catch (cause) {
      if (version === revision) error.value = cause instanceof Error ? cause.message : String(cause);
    } finally { if (version === revision) busyId.value = ""; }
  }
  async function decide(item: Approval, action: "approve" | "deny", scope?: Scope["value"]) {
    if (item.expiresAt && Date.parse(item.expiresAt) <= Date.now()) { await refresh(); return; }
    await mutate(`/api/security/approvals/${encodeURIComponent(item.id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId: project.value, action, scope, remember: Boolean(extensionPermission(item.request)) }) }, item.id);
  }
  async function revoke(ids: string[]) {
    if (!ids.length) return;
    await mutate("/api/security/grants/revoke", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId: project.value, ids }) }, ids[0]);
  }
  function reset() {
    revision++; controller?.abort(); controller = undefined; queuedGrants = false;
    approvals.value = []; grants.value = []; busyId.value = ""; error.value = ""; loading.value = false;
    resolvedIds.clear(); notifiedExpiryIds.clear(); dismissNotice();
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
  onBeforeUnmount(() => { window.clearTimeout(noticeTimer); });
  return { approvals, grants, loading, busyId, error, notice, dismissNotice, refresh, decide, revoke };
}
