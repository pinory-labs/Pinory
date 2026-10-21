/** Display translation belongs to the host; SDK errors remain portable. */
export function compactionErrorMessage(message: string): string {
  const translations: Record<string, string> = {
    "Already compacted": "已经总结过，尚无新增内容需要总结。",
    "Nothing to compact": "当前消息都在最近保留范围内，没有更早的内容可总结。",
    "Empty compaction summary; original context retained": "总结为空，原上下文已保留。",
    "Input budget exceeded; auto-compaction disabled": "输入超过预算，自动总结已关闭；未发送模型请求。请手动总结或提高预算。",
    "Input budget exceeded; compaction did not complete": "输入超过预算，总结未完成或暂时暂停；未发送模型请求。请查看总结错误后重试。"
  };
  return translations[message] ?? message;
}
