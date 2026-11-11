/** Fixed-order accordion. Only overflow stacks; rendering stays bounded. */
export function agentNavigationLayout(width: number, count: number, expanded = 0) {
  width = Math.max(0, width);
  if (!count) return { selectedWidth: 0, stacked: false, items: [] };
  const circle = 38, gap = 4;
  const selectedWidth = Math.min(128, width);
  const index = Math.max(0, Math.min(count - 1, expanded));
  const stacked = selectedWidth + (count - 1) * (circle + gap) > width;
  const start = Math.max(0, Math.min(count - 9, index - 4));
  const length = stacked ? Math.min(count, 9) : count;
  const before = index - (stacked ? start : 0), after = length - before - 1;
  const openWidth = stacked ? Math.min(selectedWidth, Math.max(54, width - (before ? 28 : 0) - (after ? 28 : 0))) : selectedWidth;
  const remaining = Math.max(0, width - openWidth);
  const leftSpace = length > 1 ? remaining * before / (length - 1) : 0;
  const rightSpace = remaining - leftSpace;
  const items = Array.from({ length }, (_, offset) => {
    const item = (stacked ? start : 0) + offset, distance = item - index, depth = Math.abs(distance);
    let left = offset * (circle + gap) + (distance > 0 ? selectedWidth - circle : 0);
    if (stacked) {
      if (!distance) left = leftSpace;
      else if (distance < 0) left = before === 1 ? 0 : offset * Math.max(0, leftSpace - 22) / (before - 1);
      else left = width - circle - (after === 1 ? 0 : (length - 1 - offset) * Math.max(0, rightSpace - 22) / (after - 1));
    }
    return { index: item, left, width: distance === 0 ? openWidth : circle, depth };
  });
  return { selectedWidth: openWidth, stacked, items };
}
