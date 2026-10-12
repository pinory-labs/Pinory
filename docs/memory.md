# 长期记忆

Pinory 的长期记忆以项目隔离为基本原则，同时允许全局记忆作为补充。

## MemPalace

MemPalace 是 Pinory 当前内置的长期记忆插件范本。

插件桥接代码：

```text
resources\extensions\mempalace
```

插件依赖：

```text
resources\extensions\mempalace\vendor
```

Python 解释器不属于 MemPalace 插件目录。便携启动时由 `runtime\python` 提供；没有便携 runtime 时使用系统 PATH 里的 Python。MemPalace 插件通过自己的 launcher 加载 `vendor\Lib\site-packages` 里的包依赖。

## 数据目录

全局记忆：

```text
userdata\.pi\data\plugin.mempalace
```

项目记忆：

```text
<cwd>\.pi\data\plugin.mempalace
```

项目本地记忆必须放项目目录，避免小红读到小白的项目记忆。

## 搜索顺序

自动搜索默认读取当前边界可用的项目记忆和全局记忆，不需要显式指定 global；项目记忆优先，全局记忆只作补充：

```text
项目本地记忆 -> 全局记忆
```

项目本地结果应优先注入。

手动 `mempalace_search` 同样默认搜索声明的两层。项目目录限制和隔离不移除合法的全局记忆层；隔离执行时宿主显式挂载自有数据。显式请求未声明的层或数据访问失败时报告错误，不会改用项目目录。目录由宿主按[统一数据规则](plugin-data-scopes.md)分配。

写入采用不同规则：`mempalace_remember` 默认写当前项目，只有显式
指定 `scope: "global"` 才写全局。读取默认叠加、写入默认隔离，避免把项目决策意外扩散到所有项目。

## 写入规则

普通聊天不自动乱写长期记忆。

适合写入：

- 用户明确说“记住”
- 长期偏好
- 项目长期决策
- 可复用流程
- 稳定身份或协作约定

不适合写入：

- 临时排错细节
- 失败命令
- 日志噪声
- token、cookie、密码、私钥、API key
- 一次性闲聊

## 自动注入

自动搜索应在上下文阶段完成，不要放在慢 hook 里拖慢每次发送。

如果搜索结果为空，工具应该返回空结果，而不是以错误码失败。

## 用户操作

用户只需要通过自然语言完成三类操作：

- 让系统记住一条本地或全局记忆
- 查看、列出或搜索现有记忆
- 根据返回的稳定 `memoryId` 删除一条或多条记忆，并明确确认删除

用户不需要处理 inbox、归档、向量、worker、缓存或重建。`mempalace_maintain`
只用于内部诊断和治理，不是普通删除入口，也不代表列出了所有可用记忆。

## 索引生命周期

活动记忆源是每条一个 UUID 文件，归档目录与活动目录同级。`palace` /
`global-palace` 是可重建的派生索引。归档、旧 palace、staging 和 backup
永远不会传给 native `mine`，也不会出现在列表、搜索或自动注入中。首次升级会
把历史 `inbox/.archived` 移到同级归档目录，并只根据活动来源重建。

重建必须遵循以下顺序：

```text
锁定同一 palace 的维护操作
-> 构建活动来源快照和只含白名单文件的临时 mine 输入
-> 在同级 staging 目录完整构建并验证新索引
-> 停止持有 live palace 的 MCP worker
-> live palace 与活动来源原子换出，staging 与新来源原子换入
-> 归档被删除的旧来源，清除检索缓存
```

项目 palace 只停止当前项目的 MemPalace worker。`global-palace` 被所有项目共享，因此全局重建必须停止所有项目的 MemPalace worker。搜索、预热、写入和重建都必须经过同一 palace 的串行锁，避免 worker 在停机与切换之间重新打开旧索引。

staging 构建失败时 live palace 和活动来源都不得变化；换入失败时必须恢复二者。
删除只有在来源和索引都切换成功后才返回成功，因此重启 worker 或再次重建也不会恢复
已删除记忆。成功后不保留永久 `palace.backup-*`，staging、old 和历史 backup 都应清理。

应用里的 heartbeat 只是 HTTP 事件流保活，不负责 MemPalace 数据维护，也不参与本次一致性事务。

## MemPalace Embedding

MemPalace 不使用 Pinory `功能模型 / Embedding` 里的 OpenAI-compatible `/embeddings` 配置。它的向量化由 MemPalace 本地 ONNX embedding 模型完成。

插件配置里可以设置：

```text
embedding.model   留空、minilm、embeddinggemma
embedding.device  留空、auto、cpu、cuda、coreml、dml
```

留空时跟随 MemPalace 自己的默认或已有配置，不改变旧记忆库。`minilm` 更轻，偏英文；`embeddinggemma` 多语言效果更好，但首次使用会下载较大的本地模型。修改已有记忆库的 embedding 模型后，需要重建索引，否则向量空间不一致。

## LLM 精炼

MemPalace 的 LLM-assisted refinement 默认关闭。关闭时，插件在 init/rebuild 时强制传 `--no-llm`，不会访问本机 Ollama，也不会调用外部模型。

需要开启时，在 MemPalace 插件配置里打开 `llm.enabled`，并从 Pinory 已配置模型中选择 `llm.model.primary`。当前只支持 OpenAI-compatible Chat Completions 模型；配置不完整时应直接报错，不允许静默回退到 Ollama。

## 梦境任务

梦境负责长期记忆治理，不是聊天总结器。

梦境可以：

- 合并重复记忆
- 处理冲突记忆
- 从最近会话提取稳定偏好
- 从项目决策中提取可复用流程

梦境不应该：

- 记录临时排错细节
- 记录敏感信息
- 没有治理价值时强行写记忆

梦境提示词属于项目配置内容，存项目本地数据目录。

梦境任务不需要额外的 MemPalace 专用通道；如果它调用记忆工具，仍然经过
`mempalace_remember`、`mempalace_list`、`mempalace_search` 或
`mempalace_delete` 的同一套来源与索引事务。它不会绕过活动来源直接修改 Palace。
