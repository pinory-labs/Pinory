import { BALL_RADIUS, PADDLE_HEIGHT, PADDLE_WIDTH, WORLD_WIDTH, type Hit, type Starbreaker } from "./engine";

const COLORS = ["#7aefce", "#7ebfff", "#b7a0ff", "#f0b184"];
type Particle = Hit & { vx: number; vy: number; age: number };
export class GameRenderer {
  private particles: Particle[] = [];
  private trail: { x: number; y: number }[] = [];
  private previous = { x: 0, y: 0 };
  private readonly game: Starbreaker;
  constructor(game: Starbreaker) {
    this.game = game;
    game.onHit = hit => {
      for (let i = 0; i < 10; i++) {
        const angle = Math.PI * 2 * i / 10;
        this.particles.push({ ...hit, vx: Math.cos(angle) * (45 + i * 5), vy: Math.sin(angle) * 70, age: 0 });
      }
      if (this.particles.length > 100) this.particles.splice(0, this.particles.length - 100);
    };
  }
  reset() { this.particles = []; this.trail = []; }
  draw(ctx: CanvasRenderingContext2D, width: number, height: number, dt: number) {
    const s = this.game.state, scale = Math.min(width / WORLD_WIDTH, height / s.height);
    ctx.clearRect(0, 0, width, height);
    ctx.save(); ctx.translate((width - WORLD_WIDTH * scale) / 2, (height - s.height * scale) / 2); ctx.scale(scale, scale);
    // Deterministic star field: no assets to download and no animation while paused.
    for (let i = 0; i < 58; i++) {
      const x = (i * 137.51 + 31) % WORLD_WIDTH, y = (i * 93.19 + 17) % s.height;
      ctx.fillStyle = i % 4 ? "#c6d8f333" : "#d9f6ed77";
      ctx.beginPath(); ctx.arc(x, y, i % 3 === 0 ? 1.3 : 0.7, 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = "#c2dfef07"; ctx.lineWidth = 1;
    for (let x = 24; x < WORLD_WIDTH; x += 36) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, s.height); ctx.stroke(); }
    for (let y = 24; y < s.height; y += 36) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(WORLD_WIDTH, y); ctx.stroke(); }
    ctx.strokeStyle = "#97c8df12";
    ctx.beginPath(); ctx.ellipse(240, s.height * 0.62, 148, 66, -0.3, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(240, s.height * 0.62, 104, 132, -0.3, 0, Math.PI * 2); ctx.stroke();
    for (const brick of s.bricks) {
      if (!brick.alive) continue;
      const gradient = ctx.createLinearGradient(brick.x, brick.y, brick.x, brick.y + brick.height);
      gradient.addColorStop(0, COLORS[brick.color]); gradient.addColorStop(1, COLORS[brick.color] + "9c");
      ctx.fillStyle = gradient; ctx.shadowColor = COLORS[brick.color] + "66"; ctx.shadowBlur = 11;
      ctx.beginPath(); ctx.roundRect(brick.x, brick.y, brick.width, brick.height, 5); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#ffffff44"; ctx.fillRect(brick.x + 6, brick.y + 2, brick.width - 12, 1);
    }
    if (s.phase === "playing" && (s.ball.x !== this.previous.x || s.ball.y !== this.previous.y)) {
      this.trail.push({ x: s.ball.x, y: s.ball.y }); if (this.trail.length > 12) this.trail.shift();
    }
    this.previous = { x: s.ball.x, y: s.ball.y };
    if (s.phase !== "playing") this.trail = [];
    this.trail.forEach((point, i) => {
      ctx.fillStyle = `rgba(151,242,218,${i / this.trail.length * 0.28})`;
      ctx.beginPath(); ctx.arc(point.x, point.y, BALL_RADIUS * i / this.trail.length, 0, Math.PI * 2); ctx.fill();
    });
    ctx.fillStyle = "#e6fff6"; ctx.shadowColor = "#95ffe0"; ctx.shadowBlur = 19;
    ctx.beginPath(); ctx.arc(s.ball.x, s.ball.y, BALL_RADIUS, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#8ce8d0"; ctx.shadowBlur = 22;
    ctx.beginPath(); ctx.roundRect(s.paddle - PADDLE_WIDTH / 2, this.game.paddleY, PADDLE_WIDTH, PADDLE_HEIGHT, 6); ctx.fill();
    ctx.shadowBlur = 0; ctx.fillStyle = "#e0fff6";
    ctx.beginPath(); ctx.roundRect(s.paddle - 24, this.game.paddleY + 3, 48, 2, 1); ctx.fill();
    for (const p of this.particles) {
      p.age += dt; p.x += p.vx * dt; p.y += p.vy * dt;
      ctx.globalAlpha = Math.max(0, 1 - p.age / 0.5); ctx.fillStyle = COLORS[p.color];
      ctx.fillRect(p.x - 2, p.y - 2, 3, 3);
    }
    this.particles = this.particles.filter(p => p.age < 0.5);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#80c8b82c"; ctx.setLineDash([4, 8]);
    ctx.beginPath(); ctx.moveTo(20, s.height - 14); ctx.lineTo(WORLD_WIDTH - 20, s.height - 14); ctx.stroke();
    ctx.restore();
  }
}
