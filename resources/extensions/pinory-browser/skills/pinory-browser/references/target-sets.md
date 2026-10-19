# 目标集合与批量步骤

Anchor 是过滤条件，不自带“结果必须唯一”的含义。TargetPlan 先生成 `main`
候选集，再依次执行全部 Anchor 过滤；完成后可以得到零个、一个或多个可见元素。

是否要求唯一，由使用定位结果的步骤决定。`click`、`type`、`check`、`hover`、
`selectOption` 等单目标动作仍要求恰好一个可见元素，避免存在歧义时静默操作
第一个结果。需要逐一处理全部匹配元素时，显式使用 `foreachTarget`：

```json
{
  "id": "process-rows",
  "type": "foreachTarget",
  "targetRef": "rows",
  "as": "row",
  "maxIterations": 50,
  "steps": [
    {
      "id": "read-row-label",
      "type": "extractText",
      "locator": { "$target": "row" },
      "saveAs": "rowLabel"
    }
  ]
}
```

`$target` 只在当前 `foreachTarget` 的子步骤内解析。运行时把匹配到的 DOM
节点保存在当前页面的临时句柄集合中；句柄不会写入 Workflow 文件、run 记录、
输出、trace 或模型可见诊断。页面导航、Frame 切换、DOM 节点被替换或循环结束后，
句柄立即失效。

集合只包含可见元素，并受 `maxIterations` 限制。空集合默认失败；只有业务上允许
“没有目标也算成功”时才设置 `allowEmpty: true`。元素数量超过上限时直接失败，
不会只处理前几个，也不会降级选择第一个元素。

Anchor 始终遵循 main-first：每个 Anchor 都从当前 `main` 候选自己的 `$(this)`
开始执行，多个 Anchor 是 AND 关系。一个 Anchor 可以找到多个证据节点；证据数量
只决定该 `main` 候选是否通过过滤，不负责选出某一个目标，也不会让结果自动变成
唯一。单目标动作消费一个目标，`foreachTarget` 消费一个有意声明的目标集合。

面对不熟悉的页面，可先使用只读的 `workflow_locator_probe`。它只报告最终匹配数、
可见数、唯一性和逐步 Anchor 过滤结果，不会点击、输入、导航、保存或执行业务动作。
