# 测试目录

从项目根目录执行 `pnpm test`。`run.mjs` 收集 Core 源码旁及本目录下的 `.test.ts`、`.test.mjs`，使用临时用户数据、运行环境和缓存目录，结束后清理。

- `apps`、`browser`、`extensions`、`secrets`：按模块组织的测试。
- `fixtures`：共用的模拟服务、测试 UI 和业务夹具；专属夹具可放在所属测试模块内。
- `verification`：需要构建产物、浏览器、服务或指定平台的独立验证，按脚本要求手动执行。
- `benchmarks`：独立性能测量，不纳入日常测试。

完整检查入口：`node tests/verification/verify-project.mjs`，依次执行类型检查、前后端构建与自动测试，结果默认写入 `userdata/runtime-home/Temp` 下的临时目录并在进程结束时删除；传入输出目录参数才会保留。其他验证默认使用夹具或临时数据；名称带 `live` 的脚本涉及现有服务或会话，运行前查看参数和作用范围。

本目录不进入 Windows 或 Docker 运行包。正式发布只带所需构建产物与运行资源，规则见 [发布说明](../docs/research/release-packaging.md)。
