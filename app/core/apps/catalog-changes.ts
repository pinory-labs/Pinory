import { randomUUID } from "node:crypto";
import { pathKey } from "../path-utils.ts";

// Version snapshots let a reconnected workspace detect changes without
// storing an event log, discovering packages again, or polling the catalog.
class AppCatalogChanges {
  private global = randomUUID();
  private sequence = 0;
  private readonly projects = new Map<string, number>();
  private readonly listeners = new Set<(project?: string) => void>();

  revision(projectDir: string): string {
    return `${this.global}:${this.projects.get(pathKey(projectDir)) ?? 0}`;
  }

  committed(projectDir: string, scope: "global" | "project"): void {
    let project = scope === "project" ? pathKey(projectDir) : undefined;
    if (project) {
      this.projects.set(project, ++this.sequence);
      if (this.projects.size > 1024) project = undefined;
    }
    if (!project) {
      this.global = randomUUID();
      this.projects.clear();
      this.sequence = 0;
    }
    for (const listener of this.listeners) {
      try { listener(project); }
      catch (error) { console.error("[Pinory] Failed to notify an App catalog subscriber", error); }
    }
  }

  subscribe(projectDir: string, update: (revision: string) => void): () => void {
    const key = pathKey(projectDir);
    const listener = (project?: string) => {
      if (!project || project === key) update(this.revision(projectDir));
    };
    listener();
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}

export const appCatalogChanges = new AppCatalogChanges();
