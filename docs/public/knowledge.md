# Index and search project knowledge

**English** · [简体中文](knowledge.zh-CN.md)

Enable `pi-knowledge` in the project. When disabled it does not load, scan folders or register tools. By default put source material under `<project>/Knowledge`, including subfolders. Set `sourceDir` to change it; relative values resolve against the project. The index and derived chunks live in `.pi/data/plugin.pi-knowledge`. The originals remain authoritative; a deleted index can be rebuilt.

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

Default hybrid retrieval combines a BM25-like keyword score and hash-vector similarity locally. It requires neither an embedding model nor an external vector database. For model embeddings, configure an embedding model and select it in the plugin. Changing the embedding mode or model requires new vectors; the old vectors are not interchangeable.

`autoSearch` looks up the latest user message in the existing index and can supply matching excerpts as hidden context. A timeout or failed lookup skips that injection. Searching does not trigger a complete scan. Enable background execution as well as automatic indexing if the project should index when no page is open. Foreground and background indexing use the same project lock.

Use `knowledge_search` to query, `/knowledge-status` for status and `/knowledge-index` to update the index. Check the source path, supported file types and indexing state before changing model settings.
