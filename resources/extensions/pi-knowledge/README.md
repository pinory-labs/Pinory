# PiAgentUI Knowledge

PiAgentUI 内置知识库插件。它只在插件启用后加载，默认使用当前项目目录下的 `Knowledge` 作为知识源目录，并递归扫描子目录。

## 数据位置

知识源文件由用户自己管理：

```text
<project>\Knowledge
```

索引缓存写入项目数据目录：

```text
<project>\.pi\data\plugin.pi-knowledge
```

缓存包括文档清单、片段、关键词索引、向量索引和运行记录。源文件仍是唯一可信数据，索引可以随时重建。

## 能力

- `knowledge_search`：搜索当前项目知识库。
- `/knowledge-status`：显示知识库状态。
- `/knowledge-index`：增量更新索引。
- `/knowledge-rebuild`：重建索引。
- `/knowledge-search <query>`：手动搜索。

## 检索方案

默认使用本地轻量 Hybrid RAG：

- 关键词 BM25-like 分数。
- 本地 hash-vector 分数。
- 两者按配置权重合并。

默认不依赖外部向量数据库，也不调用模型 embedding。需要更强语义检索时，可以在插件配置里把向量模式切换为 `Embedding 模型`，选择已配置的 OpenAI-compatible provider/model。真实 embedding 只在更新索引、重建索引和检索查询向量时调用，不影响 PiAgentUI 启动。

切换 embedding 模式或模型后，旧向量不会复用，下一次索引会自动按新的 embedding key 重建向量。

## 文件类型

默认索引文本类文件：

```text
.md,.markdown,.txt,.text,.html,.htm,.json,.jsonl,.csv,.ts,.tsx,.js,.jsx,.vue,.css,.scss,.py,.ps1,.bat,.cmd,.yml,.yaml
```

PDF、DOCX 等格式暂不默认索引，避免首版引入更重解析链路。
