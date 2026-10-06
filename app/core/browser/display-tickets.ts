/** Hermes display.observe: server-created viewer identity, single-use 30 second tickets. */
import { randomBytes } from "node:crypto";
export type DisplayViewer = { id: string; projectDir: string; session: string; expires: number; generation: number };
export class DisplayTickets {
  private tickets = new Map<string, { viewer: DisplayViewer; expires: number }>();
  mint(viewer: DisplayViewer): string {
    this.prune();
    if (this.tickets.size >= 256) throw new Error("观看连接过多，请关闭闲置面板");
    const ticket = randomBytes(32).toString("hex");
    this.tickets.set(ticket, { viewer: { ...viewer }, expires: Date.now() + 30000 }); return ticket;
  }
  consume(ticket: string, projectDir?: string): DisplayViewer {
    const value = this.tickets.get(ticket); this.tickets.delete(ticket);
    if (!value || value.expires <= Date.now() || projectDir && value.viewer.projectDir !== projectDir) throw new Error("观看票据已失效，请重新连接");
    return value.viewer;
  }
  revoke(projectDir: string): void { for (const [key, v] of this.tickets) if (v.viewer.projectDir === projectDir) this.tickets.delete(key); }
  private prune() { for (const [key, v] of this.tickets) if (v.expires <= Date.now()) this.tickets.delete(key); }
}
