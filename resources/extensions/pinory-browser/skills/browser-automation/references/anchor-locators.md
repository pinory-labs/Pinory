# Anchor Locator Authoring

Anchor 是 Unified Workflow TargetPlan 中的受限关系定位器。它适合普通 `selector`、`xpath`、`text` 或 `role` 无法稳定消除歧义，但目标与业务语义之间存在可靠 DOM 关系的场景。稳定的普通定位器应继续直接使用，不要为了形式统一而改写成 Anchor。

## Main-first 语义

下面的 TargetPlan 先用 `main.selector` 找到页面上所有 `input.amount`，再用三个 Anchor 逐步筛选这些 input：

```json
{
  "version": 1,
  "candidates": [
    {
      "strategy": "anchor",
      "main": {
        "selector": { "strategy": "selector", "value": "input.amount" },
        "kind": "input",
        "filters": { "visible": true }
      },
      "anchors": [
        {
          "name": "product",
          "formula": "$(this).closest('.product-card').find(\"*:contains('{productName}')\")",
          "params": { "productName": { "$param": "productName" } }
        },
        {
          "name": "tier",
          "formula": "$(this).closest('.tier-card').find(\"*:contains('{tierName}')\")",
          "params": { "tierName": { "$param": "tierName" } }
        },
        {
          "name": "field",
          "formula": "$(this).closest('.field-row').find(\"label:contains('Amount')\")"
        }
      ]
    }
  ],
  "expected": { "tag": "input" }
}
```

运行顺序固定如下：

1. `main` 生成候选集。`kind`、`text`、`visible` 和 `inViewport` 过滤也在 main 阶段应用。
2. 对第一个 main 候选求值时，`$(this)` 就是该候选 input。
3. `product`、`tier`、`field` 每一个公式都重新从同一个原始 input 开始。上一个 Anchor 找到的节点只作为通过证据，不会成为下一个 Anchor 的起点。
4. 某个 Anchor 找不到任何节点时，该 main 候选被筛除。
5. 多个 Anchor 是 AND 关系。候选必须通过所有 Anchor 才能存活。
6. 对存活 main 候选应用 `expected` 和最终可见性检查。只有恰好一个可见目标时定位才成功。

Anchor 不会先找业务文本再反向猜测目标，也不会自动点击第一个结果或按行号降级。

## 关系方法

所有公式必须以 `$(this)` 开始，最多包含 16 个受支持操作。选择器参数必须使用单引号或双引号包裹。

| 方法 | 作用 |
| --- | --- |
| `closest(selector)` | 从当前节点开始向上，取每个节点第一个匹配的祖先或自身。 |
| `parent()` / `parent(selector)` | 取直接父元素，可再按选择器过滤。 |
| `parents()` / `parents(selector)` | 取所有祖先，可再按选择器过滤。 |
| `find(selector)` | 在当前节点的后代中查找。 |
| `children()` / `children(selector)` | 取直接子元素，可再按选择器过滤。 |
| `next()` / `next(selector)` | 取下一个元素兄弟，可再按选择器过滤。 |
| `prev()` / `prev(selector)` | 取上一个元素兄弟，可再按选择器过滤。 |
| `siblings()` / `siblings(selector)` | 取除自身外的所有元素兄弟，可再按选择器过滤。 |
| `filter(selector)` | 只保留当前集合中匹配选择器的节点。 |
| `has(selector)` | 只保留拥有匹配后代的当前节点。 |
| `not(selector)` | 排除匹配选择器的当前节点。 |
| `eq(index)` | 取指定索引；负数从末尾计算。 |
| `first()` | 取当前集合第一个节点。 |
| `last()` | 取当前集合最后一个节点。 |

Anchor 选择器还支持受限的 `:contains(...)`、`:has(...)`、`:not(...)`、`:eq(...)`、`:first` 和 `:last`。它们由插件编译为受限 AST，不执行 Workflow 提供的 JavaScript。

## 参数替换

运行时引用会先解析，再进行 Anchor 编译：

```json
{
  "name": "quoted-name",
  "formula": "$(this).closest('.record').find(\"*:contains('{label}')\")",
  "params": {
    "label": "Women's \"A\" \\ Limited"
  }
}
```

占位符只接受 `{identifier}`。反斜杠、单双引号会转义，回车和换行会替换为空格，因此参数不能闭合字符串后注入新的 DSL 操作。参数应放在关系选择器的文本字面量中；不要用动态参数拼接 CSS 结构、方法名或任意公式片段。敏感 Workflow 参数不得用于 `workflow_locator_probe`，也不应作为定位文本。

## 结果和诊断

- `mainCandidateCount = 0`：main 没有找到候选，失败原因为 `main_no_candidates`。
- 某个 Anchor 对候选返回 0 个证据节点：该候选被筛除。若该阶段使候选总数归零，诊断记录 `failureAnchor` 和 `anchor_zero_candidates`。
- 一个 Anchor 对同一 main 候选找到多个证据节点：该候选仍通过，因为 Anchor 只证明关系存在。`evidenceMatchCount` 和 `multipleEvidenceCandidateCount` 会记录歧义，但不会从这些证据节点中选择目标。
- 所有 Anchor 通过但存活 main 候选仍有多个：最终失败为 `multiple_visible_candidates`。
- 存活 main 候选全部隐藏：隐藏元素不计入最终目标，失败为 `no_visible_candidates`。
- `expected` 排除了所有存活目标：失败为 `expected_mismatch`。

失败诊断包含每个 Anchor 执行前、通过和筛除的候选数量，以及最多三个不含 input value 的短元素摘要。成功 Workflow 不返回完整诊断或 DOM。

可用 `workflow_locator_probe` 在当前浏览器会话中只读检查 inline locator，或检查命名本地 Workflow 的 `targetRef`。探测只执行定位表达式，不点击、输入、导航、保存、录制或执行其他业务步骤。

## DOM 边界

Anchor 只适合目标和语义证据存在可靠 DOM 关系的页面结构。

**“视觉上同一行”不等于“DOM 中同一个 `tr`”。** 固定列复制、Portal、虚拟列表和 Shadow DOM 都可能让视觉相关元素位于不同 DOM 子树甚至不同 root。当前 Anchor DSL 不跨 DOM 容器建立语义映射，也不应假设 `closest(...).find(...)` 天然能找到另一份视觉副本。

这种结构应明确定位失败并检查诊断，再由 Workflow 作者选择稳定的页面语义或重新设计 TargetPlan。插件核心不得加入站点类名、固定列表格映射或“选择第一个候选”的特殊降级。
