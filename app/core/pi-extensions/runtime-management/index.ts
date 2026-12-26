import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function runtimeManagement(pi: ExtensionAPI) {
  pi.registerTool({
    name: "manage_runtime",
    label: "管理运行环境",
    description: "Use catalog to see runtime components supported by this project's execution target. Use status with a component ID and optional version requirement to check a cache hit or an installation job. Use install only for a missing allowlisted component; omit version for the latest supported version, or provide an exact version or compatible range. For Rust WebAssembly builds, use component rust with buildTarget wasm32-unknown-unknown on install and status. Installation runs on the Pinory host and returns immediately with a job ID; poll status with that ID until ready or failed. Pinory alone controls official sources, target platform, integrity checks and destination. Never supply URLs, host paths or target platforms. An isolated workload continues to see runtime as read-only.",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("catalog"), Type.Literal("status"), Type.Literal("install")]),
      component: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      version: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      buildTarget: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      jobId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 }))
    }),
    async execute(_id, args, signal, _update, context) {
      const { manageRuntime } = await import("../../runtime-installation-service.ts");
      const value = await manageRuntime({
        projectDir: context.cwd,
        sessionId: context.sessionManager.getSessionId(),
        signal
      }, args);
      return { content: [{ type: "text", text: JSON.stringify(value) }], details: value };
    }
  });
}
