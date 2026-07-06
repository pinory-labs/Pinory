# 长期记忆

PiAgentUI 的长期记忆以项目隔离为基本原则，同时允许全局记忆作为补充。

## MemPalace

MemPalace 是 PiAgentUI 当前内置的长期记忆插件范本。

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
userdata\.pi\data\mempalace
```

项目记忆：

```text
<cwd>\.pi\data\mempalace
```

项目本地记忆必须放项目目录，避免小红读到小白的项目记忆。

## 搜索顺序

自动搜索可以搜全局，但必须优先本地：

```text
项目本地记忆 -> 全局记忆
```

项目本地结果应优先注入。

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

## MemPalace Embedding

MemPalace 不使用 PiAgentUI `功能模型 / Embedding` 里的 OpenAI-compatible `/embeddings` 配置。它的向量化由 MemPalace 本地 ONNX embedding 模型完成。

插件配置里可以设置：

```text
embedding.model   留空、minilm、embeddinggemma
embedding.device  留空、auto、cpu、cuda、coreml、dml
```

留空时跟随 MemPalace 自己的默认或已有配置，不改变旧记忆库。`minilm` 更轻，偏英文；`embeddinggemma` 多语言效果更好，但首次使用会下载较大的本地模型。修改已有记忆库的 embedding 模型后，需要重建索引，否则向量空间不一致。

## LLM 精炼

MemPalace 的 LLM-assisted refinement 默认关闭。关闭时，插件在 init/rebuild 时强制传 `--no-llm`，不会访问本机 Ollama，也不会调用外部模型。

需要开启时，在 MemPalace 插件配置里打开 `llm.enabled`，并从 PiAgentUI 已配置模型中选择 `llm.model.primary`。当前只支持 OpenAI-compatible Chat Completions 模型；配置不完整时应直接报错，不允许静默回退到 Ollama。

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
