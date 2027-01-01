# macOS 原件读写验收

这份清单用于 macOS 真机验收源码中的原生适配器。交叉编译不能替代下面的 APFS、权限和浏览器测试。当前不把该适配器放进 macOS 发行包。

## 准备

1. 使用独立测试项目和测试文件，Core 私有数据目录、项目和 `TMPDIR` 都放在同一个本地 APFS 卷。不要用网络共享或链接目录。先把当前项目和 Core 数据位置记下来。
2. 确认 `node -p 'process.arch'` 的输出是 `arm64` 或 `x64`。使用 Pinory 项目所用的 Node 版本和依赖，用 Go 1.25+ 编译，可用 `PINORY_GO` 指定路径。
3. 在仓库根目录运行（服务端构建会清理 `build/` 时，原生适配器最后构建）：

```sh
node scripts/build-security-worker.mjs
node scripts/build-native-binary.mjs darwin "$(node -p 'process.arch')"
node --experimental-strip-types --test \
  app/core/workspace-binary-files.test.ts app/server/app-binary-file.integration.test.ts
```

必须看到 `native storage` 用例和 `authenticated App views` 实际运行。若被跳过，先检查 `build/security/native-binary/darwin-<架构>/transfer` 与 Node 进程的架构一致，以及终端返回的 `TMPDIR` 位于本地 APFS。Linux 专用用例跳过是正常的。

安装 Chrome 时，可将 `PINORY_BINARY_TEST_BROWSER` 指向 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` 再执行同一命令，额外验证沙箱页面的二进制读写。Safari 用下面的真实 App 流程验收。

## 手动复验

| 场景 | 预期 |
| --- | --- |
| App 打开普通文件，修改后保存原件，再关闭重开 | 路径不变、内容更新、版本更新。在编辑前后用 `stat -f '%Su:%Sg %Sp' 文件` 对照，属主、组和 POSIX 权限不变。测试 `0600` 和 `0644` 两种权限。 |
| 从同一个版本打开两次，先用另一编辑器保存，再回到 App 保存旧草稿 | App 提示版本冲突，磁盘上保留已写入的新版，App 草稿仍在。还要测上传进行中由另一编辑器保存的情况。提交前检查不是和外部进程原子比较版本。 |
| 上传中途取消或关闭 App、撤销项目权限 | 不改原件、保留尚未关闭的草稿，不留本次 `stage-*`。重新打开并重新授权之后方可保存。 |
| 另存到一个已存在的同名文件 | 未确认覆盖时不改该文件；确认后仍需目标版本匹配。取消不改变当前文档绑定。 |
| 给测试原件加 ACL 或扩展属性、改为只读、使用硬链接或目录符号链接；另测项目与暂存区不在同一卷 | 拒绝不受支持的覆盖，原件及权限、属性保持不动。允许时仍可在支持的位置另存为新文件。用 `ls -leO@ 文件` 对照。 |

建议另用实际办公 App 打开一个至少 24 MiB 的测试文件，跑一遍原件保存、另存和冲突，记录 macOS 版本、CPU 架构、使用的文件系统和复现结果。遇到失败时保留错误码和操作步骤，不提交实际业务文件。
