import assert from "node:assert/strict";
import { test } from "node:test";
import { BALL_RADIUS, Starbreaker, WORLD_WIDTH } from "../../../resources/apps/pinory-starbreaker/ui/engine.ts";

test("hits destroy a brick once and award points; the last brick clears a level", () => {
  const game = new Starbreaker(); game.launch();
  const brick = game.state.bricks[0];
  game.state.bricks.slice(1).forEach(b => { b.alive = false; });
  Object.assign(game.state.ball, { x: brick.x + brick.width / 2, y: brick.y + brick.height + BALL_RADIUS + 1, vx: 0, vy: -300 });
  game.advance(1 / 120);
  assert.equal(brick.alive, false); assert.equal(game.state.score, 10); assert.equal(game.state.best, 10);
  assert.equal(game.state.phase, "cleared"); assert.ok(game.state.ball.vy > 0);
  game.advance(1); assert.equal(game.state.score, 10);
  game.state.lives = 2; game.nextLevel();
  assert.equal(game.state.level, 2); assert.equal(game.state.lives, 3); assert.equal(game.state.bricks.length, 35);
  assert.equal(game.state.phase, "ready"); assert.equal(game.state.score, 10);
});

test("paddle reflects a descending ball and edge hits change its direction", () => {
  for (const offset of [-40, 0, 40]) {
    const game = new Starbreaker(); game.launch();
    Object.assign(game.state.ball, { x: game.state.paddle + offset, y: game.paddleY - BALL_RADIUS - 1, vx: 10, vy: 300 });
    game.advance(1 / 120);
    assert.ok(game.state.ball.vy < 0); assert.ok(game.state.ball.y <= game.paddleY - BALL_RADIUS);
    if (offset) assert.equal(Math.sign(game.state.ball.vx), Math.sign(offset));
    assert.ok(Math.abs(game.state.ball.vx) > 20, "prevent vertical loops");
    assert.equal(game.state.lives, 3);
  }
});

test("three missed balls end the game; restart preserves this instance's best score", () => {
  const game = new Starbreaker(); game.state.best = 120;
  for (let lives = 2; lives >= 0; lives--) {
    game.launch(); Object.assign(game.state.ball, { x: 8, y: game.state.height + 10, vx: 0, vy: 300 });
    game.advance(1 / 120); assert.equal(game.state.lives, lives);
    assert.equal(game.state.phase, lives ? "ready" : "over");
  }
  game.launch(); assert.equal(game.state.phase, "over");
  game.restart(); assert.equal(game.state.best, 120); assert.equal(game.state.lives, 3); assert.equal(game.state.score, 0);
});

test("rotation keeps progress, clamps the ball and permits moving before launch", () => {
  const game = new Starbreaker(); game.moveTo(-999); assert.ok(game.state.paddle > 0);
  assert.equal(game.state.ball.x, game.state.paddle);
  game.moveTo(999); assert.ok(game.state.paddle < WORLD_WIDTH); game.launch();
  game.state.score = 50; game.state.lives = 2; game.state.bricks[0].alive = false;
  game.resize(1); assert.equal(game.state.height, 320);
  assert.equal(game.state.score, 50); assert.equal(game.state.lives, 2); assert.equal(game.state.bricks[0].alive, false);
  assert.ok(game.state.ball.y < game.paddleY); game.resize(9999); assert.equal(game.state.height, 800);
});

test("long suspensions discard elapsed time and walls reflect the ball", () => {
  const game = new Starbreaker(); game.launch();
  Object.assign(game.state.ball, { x: BALL_RADIUS + 1, y: 300, vx: -300, vy: -100 });
  game.advance(60);
  assert.ok(game.state.ball.vx > 0); assert.ok(game.state.elapsed <= 0.051);
  assert.ok(Math.abs(game.state.ball.y - 300) < 10);
  game.advance(Number.NaN); assert.ok(Number.isFinite(game.state.ball.x));
});

test("clearing the fifth level wins and cannot advance past five", () => {
  const game = new Starbreaker(); game.state.level = 5; game.launch();
  const brick = game.state.bricks[0]; game.state.bricks.slice(1).forEach(b => { b.alive = false; });
  Object.assign(game.state.ball, { x: brick.x + brick.width / 2, y: brick.y + brick.height + BALL_RADIUS + 1, vx: 0, vy: -300 });
  game.advance(1 / 120); assert.equal(game.state.phase, "won"); assert.equal(game.state.score, 50);
  game.nextLevel(); assert.equal(game.state.level, 5); assert.equal(game.state.phase, "won");
});
