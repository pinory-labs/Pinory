import { controlPlane } from "../control-plane/index.ts";
import { readProjectAgent } from "../project-agents.ts";
import { withRequestIdentity } from "../request-identity.ts";
import { hostConnection } from "../platform/hosts.ts";
import { BotAccountPlatform } from "./account-platform.ts";
import { resolveBotAgentProfile, resolveBotProjectModelRuntime } from "./model-runtime.ts";
import { BotRepository } from "./repository.ts";

/** Readiness is a projection of live source settings. It cannot modify the release or its grants. */
class BotSourceReadiness {
  private readonly account = new BotAccountPlatform();
  private readonly published = new Map<string, { digest: string; ready: boolean }>();
  private readonly projects = new Set<string>();
  private all = false;
  private running = false;
  private retryDelay = 1_000;
  private timer?: ReturnType<typeof setTimeout>;
  forget(product: string) { this.published.delete(product); }

  invalidate(project?: string) {
    if (project) this.projects.add(project);
    else this.all = true;
    this.schedule(100);
  }

  private schedule(delay: number) {
    if (this.running || (this.timer && delay > 100)) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void withRequestIdentity(undefined, () => this.refresh()).catch(() => {
        console.warn("[Pinory] Bot source readiness update deferred");
      });
    }, delay);
    this.timer.unref();
  }

  private async report(product: string, digest: string, ready: boolean) {
    const last = this.published.get(product);
    if (last?.digest === digest && last.ready === ready) return;
    const next = await this.account.reportSourceReadiness(product, digest, ready, AbortSignal.timeout(10_000));
    if (next.current && next.ready === ready) this.published.set(product, { digest, ready });
    else this.published.delete(product);
  }

  private async refresh() {
    if (!hostConnection().summary() || this.running) return;
    this.running = true;
    const projects = this.all ? undefined : [...this.projects];
    this.all = false; this.projects.clear();
    const deferred = new Set<string>();
    try {
      const plane = controlPlane();
      const repo = new BotRepository(plane.database);
      const models = new Map<string, ReturnType<typeof resolveBotProjectModelRuntime>>();
      const targets = repo.readinessTargets(projects);
      for (let offset = 0; offset < targets.length; offset += 4) {
        const batch = targets.slice(offset, offset + 4);
        const observed = await Promise.allSettled(batch.map(async bot => {
          const source = plane.projects.find(bot.project_id);
          const agent = source?.executionMode === "project-isolated" && readProjectAgent(source.path, bot.agent_id);
          let ready = false;
          if (source && agent) {
            try {
              const key = JSON.stringify([source.path, bot.owner_id]);
              let prepared = models.get(key);
              if (!prepared) {
                prepared = resolveBotProjectModelRuntime(source.path, bot.owner_id);
                models.set(key, prepared);
              }
              await resolveBotAgentProfile(source.path, agent, bot, prepared);
              ready = true;
            } catch { /* Missing source model: pause admissions, preserve the release. */ }
          }
          await this.report(bot.product, bot.live_digest, ready);
        }));
        observed.forEach((result, index) => {
          if (result.status === "rejected") deferred.add(batch[index]!.project_id);
        });
      }
    } catch (error) {
      if (projects) projects.forEach(project => deferred.add(project));
      else this.all = true;
      throw error;
    } finally {
      this.running = false;
      const invalidated = this.projects.size > 0 || this.all;
      for (const project of deferred) this.projects.add(project);
      if (invalidated || deferred.size) this.schedule(invalidated ? 100 : this.retryDelay);
      this.retryDelay = deferred.size ? Math.min(this.retryDelay * 2, 60_000) : 1_000;
    }
  }
}
export const botSourceReadiness = new BotSourceReadiness();
