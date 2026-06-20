import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const pluginName = "pi-plugin-manager";

export default function pluginManager(pi: ExtensionAPI) {
  pi.registerCommand("plugin-manager", {
    description: "Show PiAgentUI plugin manager status",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        [
          "插件管理器是 PiAgentUI 系统插件。",
          "插件扫描、安装、卸载、启停、权限和依赖处理由 PiAgentUI 核心执行。",
          "OpenClaw 插件和 Skill 只能通过导入迁移到 PiAgentUI 目录规则，不能作为运行时目录直接扫描。"
        ].join("\n"),
        "info"
      );
    }
  });

  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setStatus(pluginName, "plugin manager ready");
  });
}
