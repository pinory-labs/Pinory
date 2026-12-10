import { CdpConnection, CdpPageCommands, initializePage } from "./cdp.mjs";

// Some CDP servers scope all targets to one browser socket. Discovery, page
// sessions and panel sessions must then share that socket for their lifetime.
export class BrowserCdpEndpoint {
  constructor(url) {
    this.wire = new CdpConnection(url);
  }

  async pages() {
    const { targetInfos } = await this.wire.send("Target.getTargets");
    return targetInfos.filter(t => t.type === "page").map(t => ({ id: t.targetId, url: t.url, title: t.title }));
  }

  async create(url) {
    const { targetId } = await this.wire.send("Target.createTarget", { url });
    if (!targetId) throw new Error("CDP server did not return a target ID");
    return targetId;
  }

  async closePage(targetId, { beforeSend, afterSend } = {}) {
    const method = "Target.closeTarget";
    const receipt = await beforeSend?.({ method });
    const { success } = await this.wire.send(method, { targetId });
    if (!success) throw new Error("browser refused to close the page target");
    await afterSend?.({ method, receipt });
  }

  async page(targetId, hooks = {}) {
    const target = (await this.pages()).find(t => t.id === targetId);
    if (!target) throw new Error("No page target is available");
    const { sessionId } = await this.wire.send("Target.attachToTarget", { targetId, flatten: true });
    if (!sessionId) throw new Error("CDP server did not return a page session ID");
    const connection = new PageSession(this.wire, sessionId, hooks);
    return await initializePage(connection, target);
  }

  close() { this.wire.close(); }
}

class PageSession extends CdpPageCommands {
  constructor(wire, sessionId, { beforeSend, afterSend }) {
    super();
    this.beforeSend = beforeSend;
    this.afterSend = afterSend;
    this.wsUrl = wire.wsUrl;
    this.wire = wire;
    this.pageSession = sessionId;
    this.children = new Set();
    this.closed = false;
    this.unsubscribe = [
      wire.on("Target.attachedToTarget", (p, parent) => {
        if (this.owns(parent)) this.children.add(p.sessionId);
      }),
      wire.on("Target.detachedFromTarget", p => this.children.delete(p.sessionId))
    ];
  }

  owns(id) { return id === this.pageSession || this.children.has(id); }
  async connect() {
    if (this.closed || !this.wire.socket) throw new Error("CDP page session is disconnected");
    return this;
  }
  async sendTo(id, method, params = {}, timeoutMs) {
    await this.connect();
    const sessionId = id ?? this.pageSession;
    if (!this.owns(sessionId)) throw new Error("CDP session does not belong to this page");
    const receipt = await this.beforeSend?.({ method, params, sessionId: id });
    const result = await this.wire.sendTo(sessionId, method, params, timeoutMs);
    await this.afterSend?.({ method, params, sessionId: id, receipt });
    return result;
  }
  isCrashed(id) { return this.wire.isCrashed(id ?? this.pageSession); }
  on(method, fn) {
    return this.wire.on(method, (params, id) => {
      if (!this.closed && this.owns(id)) fn(params, id === this.pageSession ? undefined : id);
    });
  }
  onClose(fn) { return this.wire.onClose(fn); }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const off of this.unsubscribe) off();
    if (this.wire.socket) void this.wire.send("Target.detachFromTarget", { sessionId: this.pageSession }).catch(() => {});
  }
}
