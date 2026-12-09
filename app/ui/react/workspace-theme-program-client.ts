import { createContext } from "react";
import type { ThemePrograms, ThemeProgramValue } from "../../../resources/extension-runtime/workspace-theme-program";
import { evaluateThemeProgram } from "../../../resources/extension-runtime/workspace-theme-evaluator";
import { isThemeData, workspaceThemeDataBytes } from "../../shared/workspace-theme-data";

export const ThemeProgramContext = createContext<ReturnType<typeof createThemeProgramClient> | null>(null);

export type ProgramFailure = "program" | "worker";
export function createThemeProgramClient(onError?: (kind: ProgramFailure) => void) {
  let worker: Worker | undefined, sequence = 0, registries = new Map<ThemePrograms, number>();
  let failed = false, closed = false;
  const jobs = new Map<number, { complete: (result: ThemeProgramValue) => void; reject: (reason: Error) => void; timer: number }>();
  const stop = () => {
    worker?.terminate();
    worker = undefined;
    registries.clear();
    for (const job of jobs.values()) {
      window.clearTimeout(job.timer);
      job.reject(new Error("主题规则已停止"));
    }
    jobs.clear();
  };
  const fault = (kind: ProgramFailure = "program") => {
    if (failed || closed) return;
    failed = true;
    stop();
    onError?.(kind);
  };
  return {
    fault,
    connect: () => {
      closed = false;
      return () => { closed = true; stop(); };
    },
    run(programs: ThemePrograms, name: string, inputs: ThemeProgramValue[]) {
      return new Promise<ThemeProgramValue>((complete, reject) => {
        const error = new Error("无法执行主题规则");
        if (failed || closed) { reject(error); return; }
        if (jobs.size >= 24) { reject(error); fault("worker"); return; }
        try {
          if (!worker) {
            worker = new Worker(new URL("./workspace-theme-program.worker.ts", import.meta.url), { type: "module" });
            worker.onmessage = ({ data }: MessageEvent<{ id: number; value: ThemeProgramValue; failed?: boolean }>) => {
              const job = jobs.get(data.id);
              if (!job) return;
              jobs.delete(data.id);
              window.clearTimeout(job.timer);
              if (data.failed) { job.reject(error); fault(); }
              else job.complete(data.value);
            };
            worker.onerror = worker.onmessageerror = () => fault("worker");
          }
          let registry = registries.get(programs);
          if (registry === undefined) {
            if (registries.size >= 8) registries.delete(registries.keys().next().value!);
            registry = ++sequence;
            registries.set(programs, registry);
            worker.postMessage({ registry, programs });
          }
          const id = ++sequence;
          jobs.set(id, { complete, reject, timer: window.setTimeout(() => fault("worker"), 3000) });
          worker.postMessage({ registry, id, name, inputs });
        } catch { reject(error); fault("worker"); }
      });
    },
    /** The same evaluator, with a tighter budget, for transactional state reducers. */
    reduce(programs: ThemePrograms, name: string, inputs: ThemeProgramValue[], original: ThemeProgramValue | undefined) {
      if (failed || closed) return original;
      try {
        const result = evaluateThemeProgram(programs, name, inputs, 10_000);
        const data = { value: result };
        if (!isThemeData(data) || new TextEncoder().encode(JSON.stringify(data)).byteLength > workspaceThemeDataBytes)
          throw new Error("主题存储超限");
        return result;
      } catch {
        // A reducer may be called while the state store is publishing.
        queueMicrotask(fault);
        return original;
      }
    },
  };
}
