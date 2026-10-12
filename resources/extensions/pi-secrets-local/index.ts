import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { getExtensionDataDirectories } from "../../extension-runtime/extension-context.ts";
import { createLocalSecretProvider } from "./provider.ts";
import { getPinoryHostApi } from "../../extension-runtime/pinory-host.ts";

async function queryCredentials(cwd: string, method: "get" | "find", params: { label?: string; query?: string; scope?: "project" | "global" }, signal?: AbortSignal) {
  const provider = createLocalSecretProvider({ data: getExtensionDataDirectories("pi-secrets-local", cwd) });
  const attempted = new Set<string>();
  for (;;) {
    signal?.throwIfAborted();
    const result = await provider.manage(method, { ...params });
    if (!result || typeof result !== "object" || Array.isArray(result)) return result;
    const locked = Array.isArray(result.lockedScopes) ? result.lockedScopes.filter((scope): scope is string => typeof scope === "string") : [];
    // A useful find result does not require unlocking unrelated lower layers.
    if (!locked.length || method === "find" && Array.isArray(result.entries) && result.entries.length > 0) return result;
    const scope = locked[0]!;
    if (attempted.has(scope)) return result;
    attempted.add(scope);
    await getPinoryHostApi("pi-secrets-local", cwd).secrets.unlock({ provider: "local", scope, signal });
  }
}

export default function localCredentials(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "local_credentials_get",
    label: "获取本地凭据",
    description: "按完整名称获取本地凭据 SecretRef。用户说‘微店登录’等凭据名时应先调用此工具，不要通过 shell、环境变量搜索或文件解密查找凭据。省略 scope 按项目、全局顺序查找；库锁定时自动弹主密码框并等待用户解锁，再继续查询。只返回名称、引用、来源层，不返回账号或密码。浏览器 Workflow 登录绑定：phone={secretRef:返回引用,field:'username'}，password={secretRef:返回引用,field:'secret'}。field 与 secretRef 平级，不能放进引用内部，也不能用 phone/password 作为字段名。",
    parameters: Type.Object({
      label: Type.String({ minLength: 1, maxLength: 120, description: "本地凭据的完整名称，例如：微店登录" }),
      scope: Type.Optional(Type.Union([Type.Literal("project"), Type.Literal("global")]))
    }),
    async execute(_id, params, signal, _onUpdate, ctx) {
      const result = await queryCredentials(ctx.cwd, "get", params, signal);
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    }
  });

  pi.registerTool({
    name: "local_credentials_find",
    label: "查找本地凭据",
    description: "按名称模糊查找本地凭据 SecretRef（credential / secret / vault）。省略 scope 按项目、全局查找，同名项目项优先。无可见匹配且有锁定层时自动弹主密码框并继续查询；已有匹配时返回结果及未查层。仅返回名称、引用和来源层，不返回账号或密码。完整名称用 local_credentials_get。不要通过 bash、read 或解密文件查找秘密。",
    parameters: Type.Object({
      query: Type.String({ maxLength: 120, description: "凭据名称，支持部分匹配；空字符串列出可见引用。" }),
      scope: Type.Optional(Type.Union([Type.Literal("project"), Type.Literal("global")]))
    }),
    async execute(_id, params, signal, _onUpdate, ctx) {
      const result = await queryCredentials(ctx.cwd, "find", params, signal);
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    }
  });
}
