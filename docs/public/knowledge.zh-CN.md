# 知识库

[English](knowledge.md) · **简体中文**

Pinory 的知识库是系统插件 `pi-knowledge`。插件未启用时不会加载、不会扫描目录、不会注册工具，也不会影响聊天启动速度。

## 默认目录

每个项目只有一个知识源目录，默认是：

```text
<project>\Knowledge
```

这个目录支持子目录。用户只需要像管理普通文件夹一样管理 Markdown、文本、代码片段等资料。

插件数据写入：

```text
<project>\.pi\data\plugin.pi-knowledge
```

这里保存索引、片段、运行记录等缓存。源文件仍然是唯一可信数据，索引可以删除后重建。

## 配置

插件配置放在项目或全局 `settings.json`：

```json
{
  "plugins": {
    "entries": {
      "pi-knowledge": {
        "enabled": true,
        "config": {
          "sourceDir": "",
          "autoIndex": true,
          "autoSearch": true
        }
      }
    }
  }
}
```

`sourceDir` 留空时使用 `<project>\Knowledge`。如果填写相对路径，会按项目目录解析；如果填写绝对路径，则直接使用该目录。

## 检索

默认使用本地轻量 Hybrid RAG：

- 关键词 BM25-like 检索。
- hash-vector 相似度检索。
- 按配置权重合并结果。

它不需要外部向量数据库，也不调用模型 embedding，因此启动和发送消息的额外负担较小。需要更强语义检索时，先在模型设置中添加 Embedding 功能模型，再在知识库插件配置里把向量模式切换为 `Embedding 模型` 并选择该模型。

真实 embedding 只在更新索引、重建索引和检索查询向量时调用。切换 embedding 模式或模型后，旧向量不会复用，下一次索引会按新的 embedding key 重建向量。

## 自动注入

`autoSearch` 开启后，发送消息时插件会用最新用户消息检索已有索引，并把相关片段作为隐藏上下文插入给模型。

自动注入有超时限制，超时或检索失败就跳过，不阻塞聊天。自动检索不会扫描或重建索引；自动索引通过宿主登记为一次性工作，不要求打开项目页面，前提是扩展启用且允许后台运行。等待时不保留索引 Worker。配置面板和 `/knowledge-index` 也可手动更新；前台与后台索引使用同一项目锁，避免同时覆盖索引。调度和资源回收遵循[后台工作](extension-background.zh-CN.md)。

## 命令和工具

- `knowledge_search`：模型可调用的知识库搜索工具。
- `/knowledge-status`：查看状态。
- `/knowledge-index`：增量更新。
- `/knowledge-rebuild`：重建索引。
- `/knowledge-search <query>`：手动搜索。

## 文件类型

默认索引文本类文件：

```text
.md,.markdown,.txt,.text,.html,.htm,.json,.jsonl,.csv,.ts,.tsx,.js,.jsx,.vue,.css,.scss,.py,.ps1,.bat,.cmd,.yml,.yaml
```

PDF、DOCX 等格式暂不默认索引，避免首版引入更重解析链路。
