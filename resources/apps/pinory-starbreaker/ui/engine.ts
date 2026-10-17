export const WORLD_WIDTH = 480;
export const BALL_RADIUS = 7;
export const PADDLE_WIDTH = 104;
export const PADDLE_HEIGHT = 12;
const STEP = 1 / 120;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
export type Brick = { x: number; y: number; width: number; height: number; color: number; alive: boolean };
export type GamePhase = "ready" | "playing" | "cleared" | "over" | "won";
export type GameState = {
  phase: GamePhase; height: number; score: number; best: number; lives: number; level: number; elapsed: number;
  paddle: number; target: number; ball: { x: number; y: number; vx: number; vy: number }; bricks: Brick[];
};
export type Hit = { x: number; y: number; color: number };

/** Fixed simulation steps keep touch, low frame rates and fast balls consistent. */
export class Starbreaker {
  readonly state: GameState = {
    phase: "ready", height: 640, score: 0, best: 0, lives: 3, level: 1, elapsed: 0,
    paddle: WORLD_WIDTH / 2, target: WORLD_WIDTH / 2, ball: { x: 240, y: 580, vx: 0, vy: 0 }, bricks: []
  };
  private accumulator = 0;
  onHit?: (hit: Hit) => void;

  constructor() { this.restart(); }
  get paddleY() { return this.state.height - 42; }
  restart() {
    Object.assign(this.state, { phase: "ready", score: 0, lives: 3, level: 1, elapsed: 0, paddle: 240, target: 240 });
    this.accumulator = 0;
    this.makeBricks(); this.parkBall();
  }
  private makeBricks() {
    const rows = Math.min(6, this.state.level + 3), columns = 7, gap = 7, margin = 26;
    const width = (WORLD_WIDTH - margin * 2 - gap * (columns - 1)) / columns;
    this.state.bricks = Array.from({ length: rows * columns }, (_, index) => ({
      x: margin + (index % columns) * (width + gap), y: 48 + Math.floor(index / columns) * 27,
      width, height: 17, color: Math.floor(index / columns) % 4, alive: true
    }));
  }
  private parkBall() {
    Object.assign(this.state.ball, { x: this.state.paddle, y: this.paddleY - BALL_RADIUS - 3, vx: 0, vy: 0 });
  }
  resize(height: number) {
    const previous = this.state.height;
    this.state.height = clamp(height, 320, 800);
    // Rotation changes the arena, never the score, level or remaining lives.
    this.state.ball.y = clamp(this.state.ball.y / previous * this.state.height, BALL_RADIUS, this.paddleY - BALL_RADIUS - 2);
    if (this.state.phase === "ready") this.parkBall();
  }
  moveTo(x: number) {
    this.state.target = clamp(x, PADDLE_WIDTH / 2 + 8, WORLD_WIDTH - PADDLE_WIDTH / 2 - 8);
    if (this.state.phase === "ready") { this.state.paddle = this.state.target; this.parkBall(); }
  }
  moveBy(delta: number) { this.moveTo(this.state.target + delta); }
  launch() {
    if (this.state.phase !== "ready") return;
    this.state.phase = "playing";
    const speed = 305 + (this.state.level - 1) * 25;
    this.state.ball.vx = speed * (this.state.level % 2 ? 0.43 : -0.43);
    this.state.ball.vy = -Math.sqrt(speed ** 2 - this.state.ball.vx ** 2);
    this.accumulator = 0;
  }
  nextLevel() {
    if (this.state.phase !== "cleared") return;
    this.state.level++; this.state.phase = "ready";
    this.state.lives = Math.min(3, this.state.lives + 1);
    this.makeBricks(); this.parkBall(); this.accumulator = 0;
  }
  advance(seconds: number) {
    if (!Number.isFinite(seconds) || seconds <= 0 || this.state.phase !== "playing") return;
    // Discard suspended time rather than sending the ball through the board on return.
    this.accumulator += Math.min(seconds, 0.05);
    while (this.accumulator >= STEP && this.state.phase === "playing") {
      this.step(STEP); this.accumulator -= STEP;
    }
  }
  private step(dt: number) {
    const s = this.state, b = s.ball;
    s.elapsed += dt;
    s.paddle += clamp(s.target - s.paddle, -720 * dt, 720 * dt);
    const oldX = b.x, oldY = b.y;
    b.x += b.vx * dt; b.y += b.vy * dt;
    if (b.x < BALL_RADIUS) { b.x = BALL_RADIUS; b.vx = Math.abs(b.vx); }
    if (b.x > WORLD_WIDTH - BALL_RADIUS) { b.x = WORLD_WIDTH - BALL_RADIUS; b.vx = -Math.abs(b.vx); }
    if (b.y < BALL_RADIUS) { b.y = BALL_RADIUS; b.vy = Math.abs(b.vy); }
    if (b.vy > 0 && oldY + BALL_RADIUS <= this.paddleY && b.y + BALL_RADIUS >= this.paddleY
      && b.x + BALL_RADIUS >= s.paddle - PADDLE_WIDTH / 2 && b.x - BALL_RADIUS <= s.paddle + PADDLE_WIDTH / 2) {
      const offset = clamp((b.x - s.paddle) / (PADDLE_WIDTH / 2), -1, 1);
      const speed = Math.min(440, Math.hypot(b.vx, b.vy) + 3);
      // A small minimum horizontal speed prevents endless straight vertical bounces.
      const angle = (Math.abs(offset) < 0.1 ? (b.vx >= 0 ? 0.1 : -0.1) : offset) * 1.05;
      b.vx = speed * Math.sin(angle); b.vy = -speed * Math.cos(angle);
      b.y = this.paddleY - BALL_RADIUS;
      this.onHit?.({ x: b.x, y: this.paddleY, color: 0 });
    }
    for (const brick of s.bricks) {
      if (!brick.alive || b.x + BALL_RADIUS < brick.x || b.x - BALL_RADIUS > brick.x + brick.width
        || b.y + BALL_RADIUS < brick.y || b.y - BALL_RADIUS > brick.y + brick.height) continue;
      brick.alive = false;
      if (oldY + BALL_RADIUS <= brick.y) { b.y = brick.y - BALL_RADIUS; b.vy = -Math.abs(b.vy); }
      else if (oldY - BALL_RADIUS >= brick.y + brick.height) { b.y = brick.y + brick.height + BALL_RADIUS; b.vy = Math.abs(b.vy); }
      else if (oldX < brick.x) { b.x = brick.x - BALL_RADIUS; b.vx = -Math.abs(b.vx); }
      else { b.x = brick.x + brick.width + BALL_RADIUS; b.vx = Math.abs(b.vx); }
      s.score += 10 * s.level; s.best = Math.max(s.best, s.score);
      this.onHit?.({ x: brick.x + brick.width / 2, y: brick.y + brick.height / 2, color: brick.color });
      if (!s.bricks.some(item => item.alive)) s.phase = s.level === 5 ? "won" : "cleared";
      break;
    }
    if (b.y - BALL_RADIUS > s.height) {
      s.lives--; s.phase = s.lives > 0 ? "ready" : "over";
      this.parkBall(); this.accumulator = 0;
    }
  }
}
