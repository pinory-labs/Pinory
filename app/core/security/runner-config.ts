import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { hostStateDir } from "../paths.ts";

export type RunnerConfig = { runtime: "auto" | "docker" | "podman"; image: string };
export const defaultRunnerConfig: RunnerConfig = { runtime: "auto", image: "" };

export function validateRunnerConfig(value: unknown): RunnerConfig {
  const input = value as Partial<RunnerConfig> | null;
  if (!input || !["auto", "docker", "podman"].includes(input.runtime ?? "")) throw new Error("请选择 Docker、Podman 或自动选择");
  if (typeof input.image !== "string") throw new Error("请填写镜像名称");
  const image = input.image.trim();
  if (image.length > 255 || image && !/^[a-zA-Z0-9][a-zA-Z0-9._/@:-]*$/.test(image)) throw new Error("镜像名称格式不正确");
  return { runtime: input.runtime!, image };
}

export class RunnerConfigStore {
  private cached?: RunnerConfig;
  private signature?: string;
  readonly file: string;
  constructor(file: string) { this.file = file; }
  read(): RunnerConfig {
    try {
      const stat = statSync(this.file);
      const signature = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
      if (!this.cached || signature !== this.signature) {
        this.cached = validateRunnerConfig(JSON.parse(readFileSync(this.file, "utf8")));
        this.signature = signature;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.cached = { ...defaultRunnerConfig }; this.signature = undefined;
    }
    return { ...this.cached };
  }
  save(value: unknown): RunnerConfig {
    const config = validateRunnerConfig(value);
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, this.file);
    this.cached = config;
    this.signature = undefined;
    return { ...config };
  }
}

export const runnerConfigStore = new RunnerConfigStore(join(hostStateDir, "security-runner.json"));
export function effectiveRunnerConfig() {
  const saved = runnerConfigStore.read();
  return {
    ...saved,
    runtime: process.env.PINORY_CONTAINER_RUNTIME?.trim().toLowerCase() || saved.runtime,
    image: process.env.PINORY_CONTAINER_IMAGE?.trim() || saved.image,
    overridden: { runtime: Boolean(process.env.PINORY_CONTAINER_RUNTIME?.trim()), image: Boolean(process.env.PINORY_CONTAINER_IMAGE?.trim()) }
  };
}
