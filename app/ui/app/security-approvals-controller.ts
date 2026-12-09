import { extensionPermission } from "../../shared/permission-settings.ts";
import { notifyPermissionChange } from "./permission-changes.ts";
import type { Approval, Grant, Scope } from "./security-approvals.ts";

export type SecurityApprovalOptions = { projectId: string; enabled: boolean; grantView: boolean; active: boolean };
export type SecurityApprovalError = { type: "refresh" } | { type: "decision"; message: string };
export type SecurityApprovalSnapshot = {
  approvals: Approval[]; grants: Grant[]; loading: boolean; busyId: string; error: SecurityApprovalError | null; notice: boolean;
};

/** One project-scoped queue for chat and settings; rendering never owns a polling loop. */
export class SecurityApprovalsController {
  private snapshot: SecurityApprovalSnapshot = { approvals: [], grants: [], loading: false, busyId: "", error: null, notice: false };
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private read: AbortController | undefined;
  private mutation: AbortController | undefined;
  private revision = 0;
  private connected = false;
  private queuedGrants = false;
  private resolvedIds = new Set<string>();
  private notifiedExpiryIds = new Set<string>();

  private options: SecurityApprovalOptions;
  constructor(options: SecurityApprovalOptions) { this.options = options; }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(patch: Partial<SecurityApprovalSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
  connect = () => {
    if (this.connected) throw new Error("Security approvals already connected");
    this.connected = true;
    document.addEventListener("visibilitychange", this.visibilityChanged);
    void this.refresh(this.options.grantView);
    return () => {
      this.connected = false;
      this.invalidate();
      clearTimeout(this.noticeTimer);
      document.removeEventListener("visibilitychange", this.visibilityChanged);
    };
  };
  updateOptions = (options: SecurityApprovalOptions) => {
    const previous = this.options;
    this.options = options;
    if (previous.projectId !== options.projectId || previous.enabled !== options.enabled) {
      this.invalidate();
      this.resolvedIds.clear();
      this.notifiedExpiryIds.clear();
      this.dismissNotice();
      this.publish({ approvals: [], grants: [], error: null });
      void this.refresh(options.grantView);
    } else if (previous.grantView !== options.grantView || previous.active !== options.active) {
      void this.refresh(options.grantView);
      this.schedule();
    }
  };
  private invalidate() {
    this.revision++;
    this.read?.abort(); this.read = undefined;
    this.mutation?.abort(); this.mutation = undefined;
    this.queuedGrants = false;
    clearTimeout(this.timer);
    this.publish({ loading: false, busyId: "" });
  }
  private canRefresh() {
    return this.connected && this.options.enabled && Boolean(this.options.projectId) && document.visibilityState === "visible";
  }
  private schedule() {
    clearTimeout(this.timer);
    if (this.canRefresh()) this.timer = setTimeout(() => void this.refresh(this.options.grantView),
      this.options.active || this.snapshot.approvals.length ? 1200 : 4000);
  }
  private visibilityChanged = () => {
    if (document.visibilityState === "visible") void this.refresh(this.options.grantView);
    else { clearTimeout(this.timer); this.read?.abort(); this.read = undefined; this.queuedGrants = false; }
  };
  dismissNotice = () => {
    clearTimeout(this.noticeTimer);
    this.noticeTimer = undefined;
    this.publish({ notice: false });
  };
  private showExpiryNotice() {
    clearTimeout(this.noticeTimer);
    this.publish({ notice: true });
    this.noticeTimer = setTimeout(this.dismissNotice, 8000);
  }
  refresh = async (includeGrants = false) => {
    if (!this.canRefresh()) return;
    if (this.read) { this.queuedGrants ||= includeGrants; return; }
    const { projectId } = this.options, version = this.revision;
    const request = new AbortController();
    this.read = request;
    this.publish({ loading: this.snapshot.approvals.length === 0 });
    try {
      const query = `?projectId=${encodeURIComponent(projectId)}`;
      const [pending, allowed] = await Promise.all([
        fetch(`/api/security/approvals${query}`, { signal: request.signal }),
        includeGrants ? fetch(`/api/security/grants${query}`, { signal: request.signal }) : null,
      ]);
      if (!pending.ok || allowed && !allowed.ok) throw new Error("Approval refresh failed");
      const pendingData = await pending.json() as { approvals?: Approval[] };
      const grantData = allowed ? await allowed.json() as { grants?: Grant[] } : null;
      if (version !== this.revision || request.signal.aborted || !this.connected) return;
      const now = Date.now(), next = pendingData.approvals ?? [];
      let expired = false;
      for (const item of [...next, ...this.snapshot.approvals]) {
        if (item.expiresAt && Date.parse(item.expiresAt) <= now
          && !this.resolvedIds.has(item.id) && !this.notifiedExpiryIds.has(item.id)) {
          this.notifiedExpiryIds.add(item.id); expired = true;
        }
      }
      if (expired) this.showExpiryNotice();
      this.publish({
        approvals: next.filter(item => !this.resolvedIds.has(item.id) && (!item.expiresAt || Date.parse(item.expiresAt) > now)),
        ...(grantData ? { grants: (grantData.grants ?? []).filter(item => !item.revokedAt && (!item.expiresAt || Date.parse(item.expiresAt) > now)) } : {}),
        error: null,
      });
    } catch {
      if (version === this.revision && !request.signal.aborted && this.connected)
        this.publish({ error: { type: "refresh" } });
    } finally {
      if (this.read === request) {
        this.read = undefined;
        this.publish({ loading: false });
        if (this.queuedGrants) { this.queuedGrants = false; void this.refresh(true); }
        else this.schedule();
      }
    }
  };
  private async mutate(url: string, body: Record<string, unknown>, id: string) {
    if (!this.connected || !this.options.enabled || this.mutation) return;
    const projectId = this.options.projectId, request = new AbortController();
    let version = this.revision;
    this.mutation = request;
    this.publish({ busyId: id, error: null });
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, projectId }), signal: request.signal });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (version !== this.revision || request.signal.aborted || !this.connected) return;
      if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
      // Invalidate a pre-decision GET before it can resurrect a resolved card.
      this.revision++; version = this.revision;
      this.read?.abort(); this.read = undefined; this.queuedGrants = false;
      this.resolvedIds.add(id);
      this.publish({ approvals: this.snapshot.approvals.filter(item => item.id !== id) });
      notifyPermissionChange(projectId);
      await this.refresh(this.options.grantView);
    } catch (cause) {
      if (version === this.revision && !request.signal.aborted && this.connected)
        this.publish({ error: { type: "decision", message: cause instanceof Error ? cause.message : String(cause) } });
    } finally {
      if (this.mutation === request) { this.mutation = undefined; this.publish({ busyId: "" }); }
    }
  }
  decide = async (item: Approval, action: "approve" | "deny" | "ignore", scope?: Scope["value"]) => {
    if (!this.snapshot.approvals.some(candidate => candidate.id === item.id)) return;
    if (item.expiresAt && Date.parse(item.expiresAt) <= Date.now()) { await this.refresh(); return; }
    await this.mutate(`/api/security/approvals/${encodeURIComponent(item.id)}`,
      { action: action === "ignore" ? "deny" : action, scope, remember: action !== "ignore" && !item.onceOnly && item.request.capability !== "secret.use" && Boolean(extensionPermission(item.request)) }, item.id);
  };
  revoke = async (ids: string[]) => {
    if (ids.length) await this.mutate("/api/security/grants/revoke", { ids }, ids[0]);
  };
}
