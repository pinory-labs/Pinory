/** One noVNC connection per panel. noVNC owns the socket and its opening handshake. */
export class BrowserDisplayConnection {
  constructor({ target, ticket, url, load, ready, error, timers = globalThis }) {
    Object.assign(this, { target, ticket, url, load, ready, error, timers });
    this.generation = 0;
    this.retries = 0;
  }
  reset() {
    ++this.generation;
    this.timers.clearTimeout(this.timer);
    this.timers.clearTimeout(this.openTimer);
    this.timer = undefined;
    this.openTimer = undefined;
    this.pending = false;
    this.stopped = false;
    const previous = this.client;
    this.client = undefined;
    previous?.disconnect();
  }
  connect(ticket) {
    this.reset();
    this.retries = 0;
    return this.open(this.generation, ticket);
  }
  ensure() {
    if (this.disposed) return;
    if (!this.target()) {
      if (this.client || this.pending || this.timer !== undefined) this.reset();
      return;
    }
    if (this.stopped || this.client || this.pending || this.timer !== undefined) return;
    return this.open(this.generation);
  }
  async open(generation, suppliedTicket) {
    const target = this.target();
    if (this.disposed || !target) return;
    this.pending = true;
    try {
      const [ticket, RFB] = await Promise.all([suppliedTicket ?? this.ticket(), this.load()]);
      if (this.disposed || generation !== this.generation || this.target() !== target) return;
      // Passing an already opened WebSocket loses early events while RFB is initializing.
      const client = new RFB(target, this.url(ticket), { shared: true });
      this.client = client;
      const started = Date.now();
      // A socket blocked before opening (for example by CSP) may emit only an
      // error inside noVNC. Never leave a zero-sized, black canvas indefinitely.
      this.openTimer = this.timers.setTimeout(() => {
        if (generation !== this.generation || this.client !== client) return;
        this.reset();
        this.stopped = true;
        this.error("", "displayConnectTimeout");
      }, 15000);
      client.addEventListener("connect", () => {
        if (generation !== this.generation || this.client !== client) return;
        this.timers.clearTimeout(this.openTimer);
        this.openTimer = undefined;
        this.error("");
      });
      client.addEventListener("disconnect", () => {
        if (generation !== this.generation || this.disposed || this.client !== client) return;
        this.timers.clearTimeout(this.openTimer);
        this.openTimer = undefined;
        this.client = undefined;
        this.retries = Date.now() - started < 5000 ? this.retries + 1 : 1;
        if (this.retries > 3) {
          this.stopped = true;
          this.error("", "displayDisconnected");
          return;
        }
        this.error("", "displayReconnecting");
        this.timer = this.timers.setTimeout(() => {
          this.timer = undefined;
          void this.open(generation);
        }, Math.min(1000 * this.retries, 3000));
      });
      this.ready(client);
    } catch (error) {
      if (generation !== this.generation || this.disposed) return;
      if (this.client) this.reset();
      // A rejected ticket must not turn passive polling into repeated authorization attempts.
      this.stopped = true;
      this.error(error instanceof Error ? error.message : String(error));
    } finally {
      if (generation === this.generation) this.pending = false;
    }
  }
  dispose() {
    this.reset();
    this.disposed = true;
  }
}
