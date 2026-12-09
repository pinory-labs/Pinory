import type { ThemePrograms, ThemeProgramValue } from "../../../resources/extension-runtime/workspace-theme-program";
import { evaluateThemeProgram } from "../../../resources/extension-runtime/workspace-theme-evaluator";

type Request = { registry: number; programs: ThemePrograms } |
  { registry: number; id: number; name: string; inputs: ThemeProgramValue[] };
const registries = new Map<number, ThemePrograms>();
globalThis.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  if ("programs" in data) {
    if (registries.size >= 8) registries.delete(registries.keys().next().value!);
    registries.set(data.registry, data.programs);
    return;
  }
  try {
    const programs = registries.get(data.registry);
    if (!programs) throw new Error("主题规则未加载");
    const value = evaluateThemeProgram(programs, data.name, data.inputs);
    globalThis.postMessage({ id: data.id, value });
  } catch {
    globalThis.postMessage({ id: data.id, failed: true });
  }
});
