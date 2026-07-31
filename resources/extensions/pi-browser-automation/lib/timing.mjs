export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

export function randomInt(min, max) {
  return Math.floor(randomBetween(min, max + 1));
}

export function bezierPoints(start, end, count = 18) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const bend = Math.max(20, Math.min(140, Math.hypot(dx, dy) * 0.25));
  const c1 = { x: start.x + dx * 0.3 + randomBetween(-bend, bend), y: start.y + dy * 0.15 + randomBetween(-bend, bend) };
  const c2 = { x: start.x + dx * 0.7 + randomBetween(-bend, bend), y: start.y + dy * 0.85 + randomBetween(-bend, bend) };
  const points = [];
  for (let index = 1; index <= count; index += 1) {
    const t = index / count;
    const mt = 1 - t;
    points.push({
      x: mt ** 3 * start.x + 3 * mt ** 2 * t * c1.x + 3 * mt * t ** 2 * c2.x + t ** 3 * end.x,
      y: mt ** 3 * start.y + 3 * mt ** 2 * t * c1.y + 3 * mt * t ** 2 * c2.y + t ** 3 * end.y
    });
  }
  return points;
}
