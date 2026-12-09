import { resolve } from "node:path";
import { readWorkspaceThemeArchive } from "../resources/extension-runtime/workspace-theme-archive.ts";
import { workspaceThemeJsonSchema, workspaceThemeName } from "../resources/extension-runtime/workspace-theme.ts";

if (process.argv.length === 3 && process.argv[2] === "--schema") {
  console.log(JSON.stringify(workspaceThemeJsonSchema(), null, 2));
} else if (process.argv.length !== 3) {
  console.error("用法：node scripts/validate-workspace-theme.mjs <主题包.zip> | --schema");
  process.exitCode = 2;
} else {
  try {
    const { theme, assets } = await readWorkspaceThemeArchive(resolve(process.argv[2]));
    console.log(`主题包有效：${workspaceThemeName(theme)}（${theme.id}），v${theme.schemaVersion} 格式`);
    console.log(`宽屏：${theme.wide?.layout.windows ? "浮动窗口" : theme.wide?.layout.grid ? "网格页面" : "分栏"}；窄屏：${theme.narrow ? "独立配置" : "标准布局"}；资源：${assets.size} 个`);
  } catch (error) {
    console.error(`无法安装主题包：${error instanceof Error ? error.message : "主题包无效"}`);
    process.exitCode = 1;
  }
}
