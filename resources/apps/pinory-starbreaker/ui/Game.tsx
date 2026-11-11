import {
observable,
observableRef
} from "mobx";
import { Observer } from "mobx-react-lite";
import {
createAppClient,
type AppHostContext,
type AppRuntimeLifecycleEvent,
} from "../../../extension-runtime/app-client";
import {
appClasses,
useAppController
} from "../../../extension-runtime/react-controller";
import { Starbreaker,WORLD_WIDTH,type GamePhase } from "./engine";
import { GameRenderer } from "./renderer";

type Props = {} & {};
export default function Game(input: Props) {
  const controller = useAppController(createGameController, {
    ...{},
    ...input,
  });

  return controller && <Observer>{controller.render}</Observer>;
}
function createGameController(_props: Props) {
  const mounts: Array<() => unknown> = [],
    disposers: Array<() => void> = [];
  const ui = observable(
    {
      arena: undefined as HTMLElement | undefined,
      canvas: undefined as HTMLCanvasElement | undefined,
      connected: false,
      immersive: false,
      mobile: false,
      hostPaused: true,
      manualPaused: false,
      pauseReason: "",
      restartConfirm: false,
      error: "",
      phase: "ready" as GamePhase,
      score: 0,
      best: 0,
      level: 1,
      lives: 3,
      remaining: 28,
      totalBricks: 28,
      safeStyle: {} as Record<string, string>,
    },
    { arena: observableRef, canvas: observableRef },
  );
  const derived = observable({
    get paused() {
      return ui.hostPaused || ui.manualPaused || ui.restartConfirm;
    },
    get showOverlay() {
      return !ui.connected || derived.paused || ui.phase !== "playing";
    },
    get overlayTag() {
      return ui.phase === "won"
        ? "MISSION COMPLETE"
        : ui.phase === "cleared"
          ? "ORBIT CLEARED"
          : "READY FOR ORBIT";
    },
    get overlayTitle() {
      return !ui.connected
        ? "正在连接…"
        : ui.hostPaused
          ? "游戏已暂停"
          : ui.manualPaused
            ? "休息一下"
            : {
                ready: ui.score ? "再来一球" : "出发，接住星光",
                playing: "休息一下",
                cleared: "星环已击碎",
                over: "这一局结束了",
                won: "五关全部完成！",
              }[ui.phase];
    },
    get overlayText() {
      return ui.hostPaused
        ? ui.pauseReason || "回到游戏后继续。"
        : ui.manualPaused
          ? "进度已保留，准备好了再继续。"
          : {
              ready: "移动挡板接住弹球，清空所有星块。",
              playing: "进度已保留。",
              cleared: "奖励一次机会，前往下一个星环。",
              over: `获得 ${ui.score} 分，再试一次？`,
              won: `获得 ${ui.score} 分，来挑战更高纪录吧。`,
            }[ui.phase];
    },
    get playLabel() {
      return !ui.connected
        ? "连接中"
        : ui.hostPaused
          ? "已暂停"
          : ui.manualPaused
            ? "继续游戏"
            : ui.phase === "cleared"
              ? "下一关"
              : ui.phase === "over" || ui.phase === "won"
                ? "再玩一次"
                : ui.score
                  ? "发球"
                  : "开始游戏";
    },
  });
  const game = new Starbreaker(),
    renderer = new GameRenderer(game);
  let animation = 0,
    observer: ResizeObserver | undefined,
    lastTime = 0,
    pointer: number | undefined;
  let drawWidth = 0,
    drawHeight = 0,
    drawScale = 1,
    dpr = 1;
  const keys = new Set<string>();
  function syncStats() {
    const s = game.state;
    ui.phase = s.phase;
    ui.score = s.score;
    ui.best = s.best;
    ui.level = s.level;
    ui.lives = s.lives;
    ui.remaining = s.bricks.filter((b) => b.alive).length;
    ui.totalBricks = s.bricks.length;
  }
  function reportError(caught: unknown) {
    ui.error = caught instanceof Error ? caught.message : String(caught);
  }
  function setHostPause(value: boolean, reason = "") {
    // Returning from another tab or host panel requires a deliberate tap to resume.
    if (value && !ui.hostPaused && game.state.phase === "playing")
      ui.manualPaused = true;
    ui.hostPaused = value;
    ui.pauseReason = reason;
    if (value) {
      keys.clear();
      pointer = undefined;
    }
    lastTime = 0;
    draw();
  }
  function hostContext(context: AppHostContext) {
    ui.immersive = context.presentation === "mobile-immersive";
    ui.mobile = client.app.getHostContext()?.platform === "mobile";
    // Measurements are local to the iframe, including when it returns to the workspace.
    const layout = context.viewport,
      area = layout?.safeArea;
    ui.safeStyle = {
      ...Object.fromEntries(
        ["top", "right", "bottom", "left"].map((side) => [
          `--game-safe-${side}`,
          `${Math.max(0, area?.[side as keyof typeof area] ?? 0)}px`,
        ]),
      ),
      "--game-content-top": `${Math.max(0, layout?.usableRect.y ?? 0)}px`,
      "--game-heading-right": `${layout?.capsule ? Math.max(0, layout.width - layout.capsule.x - (area?.right ?? 0)) : 0}px`,
    };
    const inactive =
      context.active === false ||
      context.visible === false ||
      context.obscured === true ||
      context.runtime?.state === "paused" ||
      context.runtime?.state === "failed";
    setHostPause(
      inactive,
      context.runtime?.state === "failed"
        ? "应用连接中断，重新载入后再试。"
        : "切换页面或打开菜单时会暂停。",
    );
  }
  function lifecycle(event: AppRuntimeLifecycleEvent) {
    if (event.type === "pause")
      setHostPause(true, "切换页面或打开菜单时会暂停。");
    else if (event.type === "resume" || event.type === "ready")
      setHostPause(
        !event.context.active ||
          !event.context.visible ||
          event.context.obscured === true,
      );
    else if (event.type === "visibilitychange" && !event.visible)
      setHostPause(true, "回到游戏后继续。");
    else if (event.type === "error") {
      setHostPause(true, "应用连接中断，重新载入后再试。");
      reportError(event.error);
    } else if (event.type === "closed" || event.type === "closeRequested")
      setHostPause(true);
  }
  const client = createAppClient({
    name: "pinory-starbreaker",
    uiTools: false,
    init(context) {
      ui.connected = true;
      hostContext(context);
      syncStats();
    },
    changed: hostContext,
    lifecycle,
  });
  void client.ready.catch(reportError);
  function play() {
    if (!ui.connected || ui.hostPaused || ui.restartConfirm) return;
    ui.manualPaused = false;
    lastTime = 0;
    if (game.state.phase === "over" || game.state.phase === "won") {
      renderer.reset();
      game.restart();
    }
    if (game.state.phase === "cleared") {
      renderer.reset();
      game.nextLevel();
    }
    game.launch();
    syncStats();
    draw();
    ui.canvas?.focus({ preventScroll: true });
    schedule();
  }
  function togglePause() {
    if (
      !ui.connected ||
      ui.hostPaused ||
      game.state.phase !== "playing" ||
      ui.restartConfirm
    )
      return;
    ui.manualPaused = !ui.manualPaused;
    keys.clear();
    lastTime = 0;
    draw();
    schedule();
  }
  function askRestart() {
    if (ui.hostPaused || !ui.connected) return;
    const s = game.state;
    if (s.phase === "playing" || s.score > 0 || s.lives < 3)
      ui.restartConfirm = true;
    else restart();
    keys.clear();
    draw();
  }
  function restart() {
    renderer.reset();
    game.restart();
    ui.restartConfirm = false;
    ui.manualPaused = false;
    syncStats();
    lastTime = 0;
    draw();
  }
  function cancelRestart() {
    ui.restartConfirm = false;
    lastTime = 0;
    schedule();
  }
  async function enterImmersive() {
    try {
      await client.requestDisplayMode("fullscreen");
    } catch (caught) {
      reportError(caught);
    }
  }
  function position(event: PointerEvent) {
    if (!ui.canvas || derived.paused) return;
    const bounds = ui.canvas.getBoundingClientRect();
    game.moveTo(
      (event.clientX -
        bounds.left -
        (drawWidth - WORLD_WIDTH * drawScale) / 2) /
        drawScale,
    );
    draw();
  }
  function pointerDown(event: PointerEvent) {
    if (
      derived.paused ||
      !ui.connected ||
      !event.isPrimary ||
      event.button !== 0
    )
      return;
    pointer = event.pointerId;
    ui.canvas?.setPointerCapture(event.pointerId);
    ui.canvas?.focus({ preventScroll: true });
    position(event);
  }
  function pointerMove(event: PointerEvent) {
    if (event.pointerType === "mouse" || event.pointerId === pointer)
      position(event);
  }
  function pointerEnd(event: PointerEvent) {
    if (pointer === event.pointerId) pointer = undefined;
  }
  function keyDown(event: KeyboardEvent) {
    if (
      (event.target as HTMLElement)?.tagName === "BUTTON" ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    )
      return;
    if (["ArrowLeft", "ArrowRight", "a", "d"].includes(event.key)) {
      event.preventDefault();
      if (!derived.paused) keys.add(event.key);
    } else if (
      !event.repeat &&
      (event.code === "Space" || event.key === "p" || event.key === "P")
    ) {
      event.preventDefault();
      if (
        event.code === "Space" &&
        (game.state.phase !== "playing" || ui.manualPaused)
      )
        play();
      else togglePause();
    } else if (event.key === "Escape") {
      if (ui.restartConfirm) cancelRestart();
      else if (!ui.manualPaused) togglePause();
    }
  }
  function resize() {
    if (!ui.canvas || !ui.arena) return;
    const bounds = ui.arena.getBoundingClientRect();
    drawWidth = bounds.width;
    drawHeight = bounds.height;
    if (drawWidth <= 0 || drawHeight <= 0) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    ui.canvas.width = Math.round(drawWidth * dpr);
    ui.canvas.height = Math.round(drawHeight * dpr);
    game.resize((WORLD_WIDTH * drawHeight) / drawWidth);
    drawScale = Math.min(
      drawWidth / WORLD_WIDTH,
      drawHeight / game.state.height,
    );
    draw();
  }
  function draw(dt = 0) {
    const ctx = ui.canvas?.getContext("2d");
    if (!ctx || !drawWidth || !drawHeight) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderer.draw(ctx, drawWidth, drawHeight, dt);
  }
  function schedule() {
    if (!animation && !derived.paused && game.state.phase === "playing")
      animation = requestAnimationFrame(tick);
  }
  function tick(time: number) {
    animation = 0;
    if (derived.paused || game.state.phase !== "playing") {
      lastTime = 0;
      return;
    }
    const dt = lastTime ? Math.min((time - lastTime) / 1000, 0.05) : 0;
    lastTime = time;
    const direction =
      Number(keys.has("ArrowRight") || keys.has("d")) -
      Number(keys.has("ArrowLeft") || keys.has("a"));
    if (direction) game.moveBy(direction * 570 * dt);
    game.advance(dt);
    syncStats();
    draw(dt);
    schedule();
  }
  function keyUp(event: KeyboardEvent) {
    keys.delete(event.key);
  }
  function onBlur() {
    keys.clear();
    if (game.state.phase === "playing") {
      ui.manualPaused = true;
      lastTime = 0;
    }
  }
  mounts.push(() => {
    observer = new ResizeObserver(resize);
    observer.observe(ui.arena!);
    resize();
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", keyUp);
    window.addEventListener("blur", onBlur);
  });
  disposers.push(() => {
    cancelAnimationFrame(animation);
    observer?.disconnect();
    client.dispose();
    window.removeEventListener("keydown", keyDown);
    window.removeEventListener("keyup", keyUp);
    window.removeEventListener("blur", onBlur);
  });
  const refs = {
    arena: (element: NonNullable<typeof ui.arena> | null) => {
      ui.arena = element ?? undefined;
    },
    canvas: (element: NonNullable<typeof ui.canvas> | null) => {
      ui.canvas = element ?? undefined;
    },
  };
  return {
    api: {},
    mount() {
      for (const start of mounts) start();
    },
    dispose() {
      for (const stop of disposers.splice(0).reverse()) stop();
    },
    render: () => (
      <>
        <main
          style={{ ...ui.safeStyle }}
          data-phase={ui.phase}
          data-paused={derived.paused}
          data-connected={ui.connected}
          className={appClasses("game-shell", { immersive: ui.immersive })}
        >
          <section className={appClasses("game-info")}>
            <header className={appClasses("game-heading")}>
              <div aria-hidden="true" className={appClasses("game-emblem")}>
                <svg viewBox="0 0 40 40">
                  <circle cx="20" cy="20" r="9" />
                  <ellipse
                    cx="20"
                    cy="20"
                    rx="18"
                    ry="6"
                    transform="rotate(-35 20 20)"
                  />
                  <circle cx="32" cy="9" r="2" />
                </svg>
              </div>
              <div>
                <p className={appClasses("eyebrow")}>{"PINORY ARCADE"}</p>
                <h1>{"星环弹球"}</h1>
              </div>
            </header>
            <div aria-label="游戏进度" className={appClasses("game-stats")}>
              <div className={appClasses("stat-score")}>
                <span>{"得分"}</span>
                <strong data-testid="score">
                  {ui.score.toString().padStart(4, "0")}
                </strong>
              </div>
              <div>
                <span>{"关卡"}</span>
                <strong data-testid="level">
                  {ui.level}
                  <small>{" / 5"}</small>
                </strong>
              </div>
              <div>
                <span>{"机会"}</span>
                <strong
                  aria-label={`剩余 ${ui.lives} 次机会`}
                  className={appClasses("game-lives")}
                >
                  {Array.from({ length: 3 }, (_, index) => index + 1).map(
                    (i) => (
                      <i
                        key={i}
                        className={appClasses({ empty: i > ui.lives })}
                      />
                    ),
                  )}
                </strong>
              </div>
            </div>
            <div className={appClasses("game-guide")}>
              <span className={appClasses("guide-line")} />
              <p>
                {"接住星光，击碎星环。"}
                <br />
                {"五个关卡，三次机会。"}
              </p>
            </div>
            <div className={appClasses("game-actions")}>
              <button
                type="button"
                disabled={
                  !ui.connected || ui.hostPaused || ui.phase !== "playing"
                }
                className={appClasses("quiet-button")}
                onClick={() => {
                  (() => {
                    togglePause();
                  })();
                }}
              >
                {derived.paused ? "继续" : "暂停"}
              </button>
              <button
                type="button"
                disabled={!ui.connected || ui.hostPaused}
                className={appClasses("quiet-button")}
                onClick={() => {
                  (() => {
                    askRestart();
                  })();
                }}
              >
                {"重开"}
              </button>
              {ui.mobile && !ui.immersive ? (
                <button
                  type="button"
                  disabled={!ui.connected || ui.hostPaused}
                  className={appClasses("quiet-button")}
                  onClick={() => {
                    (() => {
                      enterImmersive();
                    })();
                  }}
                >
                  {"全屏"}
                </button>
              ) : null}
            </div>
            <p className={appClasses("game-best")}>
              {"本次最高 "}
              <b>{ui.best.toString().padStart(4, "0")}</b>
            </p>
          </section>
          <section
            ref={refs.arena}
            aria-label="弹球场地"
            className={appClasses("game-arena")}
          >
            <canvas
              ref={refs.canvas}
              aria-label="弹球游戏，拖动挡板或使用左右方向键"
              tabIndex={0}
              onPointerDown={(event) => {
                (() => {
                  pointerDown(event as unknown as PointerEvent);
                })();
              }}
              onPointerMove={(event) => {
                (() => {
                  pointerMove(event as unknown as PointerEvent);
                })();
              }}
              onPointerUp={(event) => {
                (() => {
                  pointerEnd(event as unknown as PointerEvent);
                })();
              }}
              onPointerCancel={(event) => {
                (() => {
                  pointerEnd(event as unknown as PointerEvent);
                })();
              }}
            />
            <div aria-hidden="true" className={appClasses("arena-label")}>
              <span>
                {"SECTOR "}
                {ui.level.toString().padStart(2, "0")}
              </span>
              <span>
                {ui.remaining}
                {" / "}
                {ui.totalBricks}
              </span>
            </div>
            {derived.showOverlay ? (
              <div className={appClasses("game-overlay")}>
                {ui.restartConfirm ? (
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="restart-title"
                    className={appClasses("game-card")}
                  >
                    <p className={appClasses("eyebrow")}>{"NEW ORBIT"}</p>
                    <h2 id="restart-title">{"重新开始？"}</h2>
                    <p>{"这一局的进度会清空。"}</p>
                    <button
                      type="button"
                      className={appClasses("primary-button")}
                      onClick={() => {
                        (() => {
                          restart();
                        })();
                      }}
                    >
                      {"重新开始"}
                    </button>
                    <button
                      type="button"
                      className={appClasses("text-button")}
                      onClick={() => {
                        (() => {
                          cancelRestart();
                        })();
                      }}
                    >
                      {"继续这一局"}
                    </button>
                  </div>
                ) : (
                  <div className={appClasses("game-card")}>
                    <p className={appClasses("eyebrow")}>
                      {derived.overlayTag}
                    </p>
                    <h2>{derived.overlayTitle}</h2>
                    <p>{derived.overlayText}</p>
                    <button
                      type="button"
                      disabled={!ui.connected || ui.hostPaused}
                      className={appClasses("primary-button")}
                      onClick={() => {
                        (() => {
                          play();
                        })();
                      }}
                    >
                      {derived.playLabel}
                    </button>
                    {ui.phase === "ready" && ui.score === 0 ? (
                      <p className={appClasses("game-footnote")}>
                        {"返回工作区保留进度"}
                        <br />
                        {"关闭或重新载入会重新开始"}
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            ) : null}
          </section>
          <footer className={appClasses("game-footer")}>
            <span>
              <span className={appClasses("touch-hint")}>
                {"在场地内左右拖动"}
              </span>
              <span className={appClasses("keyboard-hint")}>
                {"鼠标移动 / ← → 移动 · 空格发球 · P 暂停"}
              </span>
            </span>
            <span
              className={appClasses("status-dot", {
                stopped: derived.paused || ui.phase !== "playing",
              })}
            />
          </footer>
          {ui.error ? (
            <p role="alert" className={appClasses("game-error")}>
              {ui.error}
            </p>
          ) : null}
        </main>
      </>
    ),
  };
}
