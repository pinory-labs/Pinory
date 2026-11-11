import {
observable,
observableRef
} from "mobx";
import { Observer } from "mobx-react-lite";
import {
appClasses,
useAppController
} from "../../../extension-runtime/react-controller";
import "./Browser.css";
import { browserRequest,browserTool,screenWsUrl,withBrowserLoading } from "./client.ts";

type Props = {
  projectId: string;
  active?: boolean;
} & {};
export default function Browser(input: Props) {
  const controller = useAppController(createBrowserController, {
    ...{},
    ...input,
  });

  return controller && <Observer>{controller.render}</Observer>;
}
function createBrowserController(props: Props) {
  const mounts: Array<() => unknown> = [],
    disposers: Array<() => void> = [];
  const ui = observable(
    {
      state: { runtimes: [], tabs: [] } as any,
      viewer: "",
      error: "",
      busy: false,
      connecting: false,
      screen: undefined as HTMLElement | undefined,
      image: undefined as HTMLImageElement | undefined,
      address: "",
      settings: false,
      accounts: [] as any[],
      accountId: "default",
      mode: "fingerprint",
      seed: "",
      browserPath: "",
      environment: null as any,
      installing: false,
      addressEditing: false,
    },
    { screen: observableRef, image: observableRef },
  );
  const derived = observable({
    get held() {
      return ui.state.lease?.heldByCurrentPanel === true;
    },
    get pageCrashed() {
      return (
        ui.state.runtime?.pageStatus === "crashed" ||
        ui.state.view?.crashed === true
      );
    },
    get heading() {
      return derived.pageCrashed
        ? "页面已崩溃 · 任务未自动重跑"
        : derived.held
          ? "你正在操作 · Agent 已暂停"
          : ui.state.lease?.active
            ? "另一个窗口正在操作"
            : "正在观看 · Agent 可以继续";
    },
  });
  let rfb: any,
    disposed = false,
    polling = false,
    streamConnecting = false,
    timer: ReturnType<typeof setTimeout>,
    renewTimer: ReturnType<typeof setInterval>,
    generation = 0,
    streamGeneration = 0,
    lastLeaseEpoch = -1,
    reconnects = 0,
    dialedAt = 0;
  let actionQueue = Promise.resolve(),
    pollRequest: Promise<any> | undefined,
    pendingActions = 0,
    keyTimer: ReturnType<typeof setTimeout>;
  const pendingKeys: Record<string, unknown>[] = [];
  function apply(value: any) {
    const epoch = Number(value.lease?.epoch ?? 0);
    if (epoch < lastLeaseEpoch) return;
    lastLeaseEpoch = epoch;
    ui.state = { ...ui.state, ...value };
    if (value.view?.url && !ui.addressEditing) ui.address = value.view.url;
    if (rfb) rfb.viewOnly = !derived.held;
  }
  async function run(action: string, payload?: Record<string, unknown>) {
    if (disposed || pendingActions >= 16) return;
    pendingActions++;
    ui.busy = true;
    actionQueue = actionQueue
      .then(async () => {
        if (disposed) return;
        if (pollRequest) await pollRequest.catch(() => {});
        if (["pointer", "wheel", "key"].includes(action))
          payload = {
            ...payload,
            epoch: ui.state.view?.epoch,
            targetId: ui.state.view?.targetId,
          };
        ui.error = "";
        try {
          const value = await browserRequest(
            props.projectId,
            action,
            ui.viewer,
            payload,
          );
          if (action === "select_session") lastLeaseEpoch = -1;
          apply(value);
          if (action === "select_session") {
            ++streamGeneration;
            rfb?.disconnect();
            rfb = undefined;
            reconnects = 0;
            await attach();
          }
        } catch (e) {
          ui.error = e instanceof Error ? e.message : String(e);
        }
      })
      .finally(() => {
        pendingActions--;
        ui.busy = pendingActions > 0;
      });
    return actionQueue;
  }
  async function connect() {
    if (!props.projectId || disposed) return;
    ui.connecting = true;
    ui.error = "";
    const seq = ++generation;
    try {
      ++streamGeneration;
      rfb?.disconnect();
      rfb = undefined;
      reconnects = 0;
      const value = await browserRequest(
        props.projectId,
        "observe",
        ui.viewer || undefined,
      );
      if (disposed || seq !== generation) {
        void browserRequest(props.projectId, "close_panel", value.viewerId);
        return;
      }
      ui.viewer = value.viewerId;
      lastLeaseEpoch = -1;
      apply(value);
      await attach(value.ticket);
    } catch (e) {
      ui.error = e instanceof Error ? e.message : String(e);
    } finally {
      ui.connecting = false;
    }
  }
  async function attach(ticket?: string) {
    if (
      ui.state.display?.backend !== "rfb" ||
      !ui.screen ||
      disposed ||
      streamConnecting
    )
      return;
    streamConnecting = true;
    try {
      ticket ??= (await browserRequest(props.projectId, "ticket", ui.viewer))
        .ticket;
      // noVNC is loaded only while watching a Linux visible session. The task viewport stays fixed.
      // @ts-ignore noVNC publishes ES modules without TypeScript declarations.
      const { default: RFB } = await import("@novnc/novnc");
      if (disposed) return;
      const seq = ++streamGeneration,
        ws = new WebSocket(screenWsUrl(ticket!));
      ws.binaryType = "arraybuffer";
      let closeCode = 0;
      ws.addEventListener("close", (event) => {
        closeCode = event.code;
      });
      const client = new RFB(ui.screen, ws, { shared: true });
      rfb = client;
      client.scaleViewport = true;
      client.resizeSession = false;
      client.viewOnly = !derived.held;
      client.focusOnClick = true;
      client.qualityLevel = 7;
      dialedAt = Date.now();
      client.addEventListener("connect", () => {
        if (seq === streamGeneration) ui.error = "";
      });
      client.addEventListener("disconnect", () => {
        if (rfb === client) rfb = undefined;
        if (disposed || seq !== streamGeneration) return;
        if (closeCode === 4000) {
          ui.state.lease = { ...ui.state.lease, heldByCurrentPanel: false };
          ui.error = "另一个窗口已接管，正在恢复观看";
        }
        if (closeCode === 4003) {
          ui.error = "观看授权已撤销，请重新连接";
          return;
        }
        reconnects = Date.now() - dialedAt < 5000 ? reconnects + 1 : 1;
        if (reconnects > 3) {
          ui.error = "画面连接已断开，请点重新连接";
          return;
        }
        setTimeout(
          () => {
            if (!disposed && seq === streamGeneration)
              void attach().catch((e) => {
                ui.error = String(e);
              });
          },
          Math.min(1000 * reconnects, 3000),
        );
      });
    } finally {
      streamConnecting = false;
    }
  }
  async function poll() {
    if (
      !disposed &&
      ui.viewer &&
      !ui.busy &&
      !polling &&
      !document.hidden &&
      props.active !== false
    ) {
      polling = true;
      try {
        pollRequest = browserRequest(
          props.projectId,
          "refresh",
          ui.viewer,
        ).then((value) => {
          if (!disposed) apply(value);
        });
        await pollRequest;
        if (!rfb && reconnects <= 3 && ui.state.display?.backend === "rfb")
          await attach();
      } catch (e) {
        ui.error = e instanceof Error ? e.message : String(e);
      } finally {
        polling = false;
        pollRequest = undefined;
      }
    }
    if (!disposed)
      timer = setTimeout(
        poll,
        ui.state.display?.backend === "rfb" ? 3000 : 1000,
      );
  }
  function pointer(event: PointerEvent) {
    if (!derived.held || !ui.image || !ui.state.view?.metrics) return;
    const rect = ui.image.getBoundingClientRect(),
      m = ui.state.view.metrics;
    const scale = Math.min(
      rect.width / m.viewportWidth,
      rect.height / m.viewportHeight,
    );
    const x =
      (event.clientX - rect.left - (rect.width - m.viewportWidth * scale) / 2) /
      scale;
    const y =
      (event.clientY -
        rect.top -
        (rect.height - m.viewportHeight * scale) / 2) /
      scale;
    if (x < 0 || y < 0 || x > m.viewportWidth || y > m.viewportHeight) return;
    ui.screen?.focus();
    void run("pointer", { kind: "click", x, y });
  }
  function key(event: KeyboardEvent) {
    if (!derived.held || ui.state.display?.backend === "rfb") return;
    event.preventDefault();
    pendingKeys.push({
      key: event.key,
      code: event.code,
      text:
        event.key.length === 1 && !event.ctrlKey && !event.metaKey
          ? event.key
          : undefined,
      modifiers:
        (event.altKey ? 1 : 0) |
        (event.ctrlKey ? 2 : 0) |
        (event.metaKey ? 4 : 0) |
        (event.shiftKey ? 8 : 0),
    });
    clearTimeout(keyTimer);
    keyTimer = setTimeout(flushKeys, 20);
  }
  function flushKeys() {
    if (!pendingKeys.length || disposed) return;
    const events = pendingKeys.splice(0, 32);
    void run("key", { events }).then(() => {
      if (pendingKeys.length) flushKeys();
    });
  }
  function wheel(event: WheelEvent) {
    if (!derived.held || ui.state.display?.backend === "rfb") return;
    event.preventDefault();
    void run("wheel", {
      epoch: ui.state.view.epoch,
      targetId: ui.state.view.targetId,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
    });
  }
  function paste(event: ClipboardEvent) {
    if (!derived.held || !rfb) return;
    const text = event.clipboardData?.getData("text");
    if (text) {
      event.preventDefault();
      rfb.clipboardPasteFrom(text);
    }
  }
  async function configure() {
    ui.settings = !ui.settings;
    if (!ui.settings) return;
    try {
      const result = await browserTool(props.projectId, "account_list");
      ui.accounts = result.accounts ?? result.items ?? [];
      ui.environment = await browserTool(
        props.projectId,
        "browser_environment",
      );
      chooseAccount();
    } catch (e) {
      ui.error = String(e);
    }
  }
  function chooseAccount() {
    const account = ui.accounts.find(
      (a) => (a.id ?? a.accountId) === ui.accountId,
    );
    ui.mode = account?.mode ?? "fingerprint";
    ui.seed =
      account?.fingerprintSeed === undefined
        ? ""
        : String(account.fingerprintSeed);
    ui.browserPath = account?.browserPath ?? "";
  }
  async function save() {
    ui.busy = true;
    try {
      const current = ui.accounts.find((a) => a.id === ui.accountId) ?? {};
      const allowed = [
        "profileName",
        "timezone",
        "locale",
        "gpuMode",
        "disableSpoofing",
        "interactionMode",
        "viewport",
        "allowedDomains",
        "proxyServer",
        "proxyRef",
      ];
      const fields = Object.fromEntries(
        allowed
          .filter((k) => current[k] !== undefined)
          .map((k) => [k, current[k]]),
      );
      await browserTool(props.projectId, "account_save", {
        ...fields,
        accountId: ui.accountId,
        accountScope: "project",
        mode: ui.mode,
        ...(ui.mode === "fingerprint"
          ? { fingerprintSeed: Number(ui.seed) }
          : {}),
        browserPath: ui.browserPath,
        confirm: true,
      });
      ui.settings = false;
      ui.error = "";
    } catch (e) {
      ui.error = String(e);
    } finally {
      ui.busy = false;
    }
  }
  async function install() {
    ui.installing = true;
    ui.error = "";
    try {
      await browserTool(
        props.projectId,
        ui.mode === "fingerprint" ? "fingerprint_install" : "browser_install",
        { confirm: true },
      );
      ui.environment = await browserTool(
        props.projectId,
        "browser_environment",
      );
    } catch (e) {
      ui.error = String(e);
    } finally {
      ui.installing = false;
    }
  }
  mounts.push(() => {
    void withBrowserLoading(connect);
    timer = setTimeout(poll, 1000);
    renewTimer = setInterval(() => {
      if (derived.held && !disposed) void run("renew_control");
    }, 20000);
  });
  disposers.push(() => {
    disposed = true;
    ++generation;
    clearTimeout(timer);
    clearTimeout(keyTimer);
    clearInterval(renewTimer);
    rfb?.disconnect();
    if (ui.viewer)
      void browserRequest(props.projectId, "close_panel", ui.viewer).catch(
        () => {},
      );
  });
  const refs = {
    screen: (element: NonNullable<typeof ui.screen> | null) => {
      ui.screen = element ?? undefined;
    },
    image: (element: NonNullable<typeof ui.image> | null) => {
      ui.image = element ?? undefined;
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
        <section className={appClasses("browser-screen-panel")}>
          <header className={appClasses("browser-screen-toolbar")}>
            <span>
              {ui.state.runtime?.accountId
                ? `账号 ${ui.state.runtime.accountId}`
                : "任务浏览器"}
            </span>
            <button
              title="浏览器与账号设置"
              onClick={() => {
                (() => {
                  configure();
                })();
              }}
            >
              {"⚙"}
            </button>
            <button
              disabled={ui.connecting || ui.busy}
              onClick={() => {
                (() => {
                  run("refresh");
                })();
              }}
            >
              {"刷新"}
            </button>
            <button
              disabled={!ui.state.session || ui.busy}
              onClick={() => {
                (() => {
                  run(derived.held ? "release_control" : "take_control");
                })();
              }}
            >
              {derived.held ? "交还 Agent" : "接管"}
            </button>
          </header>
          {ui.state.session ? (
            <div className={appClasses("browser-screen-status")}>
              {derived.heading}
              <small>
                {ui.state.display?.backend === "rfb"
                  ? "实时画面"
                  : "截图兼容方式"}
              </small>
            </div>
          ) : null}
          {ui.state.runtimes?.length > 1 ? (
            <div className={appClasses("browser-screen-select")}>
              <select
                value={ui.state.session}
                onChange={(event) => {
                  (() => {
                    run("select_session", {
                      session: (
                        (event as unknown as Event).target as HTMLSelectElement
                      ).value,
                    });
                  })();
                }}
              >
                {(ui.state.runtimes ?? []).map((runtime: { session: string; accountId?: string; sessionName?: string }) => (
                  <option key={runtime.session} value={runtime.session}>
                    {runtime.accountId || "浏览器"}
                    {" / "}
                    {runtime.sessionName || runtime.session}
                    {" · "}
                    {runtime.session.slice(1, 7)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {ui.state.session ? (
            <form
              className={appClasses("browser-screen-address")}
              onSubmit={(event) => {
                (() => {
                  event.preventDefault();
                  ui.addressEditing = false;
                  run("navigate", { url: ui.address });
                })();
              }}
            >
              <button
                type="button"
                disabled={!derived.held}
                onClick={() => {
                  (() => {
                    run("history", { action: "back" });
                  })();
                }}
              >
                {"‹"}
              </button>
              <input
                value={ui.address ?? ""}
                readOnly={!derived.held}
                aria-label="网页地址"
                onChange={(event) => {
                  (() => {
                    ui.address = event.currentTarget.value as typeof ui.address;
                  })();
                }}
                onFocus={() => {
                  (() => {
                    ui.addressEditing = true;
                  })();
                }}
                onBlur={() => {
                  (() => {
                    ui.addressEditing = false;
                  })();
                }}
              />
              <button disabled={!derived.held}>{"↵"}</button>
            </form>
          ) : null}
          {ui.state.tabs?.length > 1 ? (
            <div className={appClasses("browser-screen-tabs")}>
              {(ui.state.tabs ?? []).map((tab: { targetId?: string; id?: string; active?: boolean; url?: string; title?: string }) => (
                <button
                  key={tab.targetId ?? tab.id}
                  aria-pressed={tab.active}
                  title={tab.url}
                  onClick={() => {
                    (() => {
                      run("switch_tab", { targetId: tab.targetId ?? tab.id });
                    })();
                  }}
                >
                  {tab.title || "标签页"}
                </button>
              ))}
            </div>
          ) : null}
          {ui.error ? (
            <div role="alert" className={appClasses("browser-screen-error")}>
              {ui.error}
              <button
                onClick={() => {
                  (() => {
                    connect();
                  })();
                }}
              >
                {"重新连接"}
              </button>
            </div>
          ) : null}
          {derived.pageCrashed ? (
            <div role="alert" className={appClasses("browser-screen-error")}>
              {"页面已崩溃，账号数据仍保留。"}
              {derived.held
                ? "确认执行情况后可恢复页面。"
                : "接管后可恢复页面。"}
              <button
                disabled={!derived.held || ui.busy}
                onClick={() => {
                  (() => {
                    run("history", { action: "reload" });
                  })();
                }}
              >
                {"恢复页面"}
              </button>
            </div>
          ) : null}
          {ui.settings ? (
            <div className={appClasses("browser-screen-settings")}>
              <label>
                {"账号"}
                <select
                  value={ui.accountId ?? ""}
                  onChange={(event) => {
                    (() => {
                      ui.accountId = event.currentTarget
                        .value as typeof ui.accountId;
                    })();
                    (() => {
                      chooseAccount();
                    })();
                  }}
                >
                  <option value="default">{"default（默认）"}</option>
                  {(ui.accounts.filter((a) => a.id !== "default") ?? []).map(
                    (a) => (
                      <option key={a.id} value={a.id}>
                        {a.id}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <label>
                {"使用哪个浏览器"}
                <select
                  value={ui.mode ?? ""}
                  onChange={(event) => {
                    (() => {
                      ui.mode = event.currentTarget.value as typeof ui.mode;
                    })();
                  }}
                >
                  <option value="fingerprint">
                    {"fingerprint-chromium（固定指纹）"}
                  </option>
                  <option value="chrome">{"Google Chrome"}</option>
                </select>
              </label>
              {ui.mode === "fingerprint" ? (
                <label>
                  {"固定指纹 seed"}
                  <input
                    value={ui.seed ?? ""}
                    inputMode="numeric"
                    placeholder="保留已有数值；新账号填 1–4294967295"
                    onChange={(event) => {
                      (() => {
                        ui.seed = event.currentTarget.value as typeof ui.seed;
                      })();
                    }}
                  />
                </label>
              ) : null}
              <label>
                {"浏览器路径（留空自动查找）"}
                <input
                  value={ui.browserPath ?? ""}
                  placeholder="chrome.exe 或 Linux chrome 的完整路径"
                  onChange={(event) => {
                    (() => {
                      ui.browserPath = event.currentTarget
                        .value as typeof ui.browserPath;
                    })();
                  }}
                />
              </label>
              <p>
                {
                  "账号保留原 Profile、登录状态和代理。修改浏览器后，在当前任务结束后启动的新会话生效。"
                }
              </p>
              <button
                disabled={ui.installing}
                onClick={() => {
                  (() => {
                    install();
                  })();
                }}
              >
                {ui.installing
                  ? "正在校验并安装…"
                  : ui.mode === "fingerprint"
                    ? "安装 / 更新指纹浏览器"
                    : "安装 Chromium"}
              </button>
              <button
                disabled={ui.busy || ui.installing}
                onClick={() => {
                  (() => {
                    save();
                  })();
                }}
              >
                {"保存"}
              </button>
            </div>
          ) : null}
          <div
            ref={refs.screen}
            tabIndex={0}
            className={appClasses("browser-screen-canvas")}
            onKeyDown={(event) => {
              (() => {
                key(event as unknown as KeyboardEvent);
              })();
            }}
            onWheel={(event) => {
              (() => {
                wheel(event as unknown as WheelEvent);
              })();
            }}
            onPaste={(event) => {
              (() => {
                paste(event as unknown as ClipboardEvent);
              })();
            }}
          >
            {ui.state.display?.backend !== "rfb" && ui.state.view?.image ? (
              <img
                ref={refs.image}
                src={ui.state.view.image}
                alt="当前任务的浏览器画面"
                onPointerUp={(event) => {
                  (() => {
                    pointer(event as unknown as PointerEvent);
                  })();
                }}
                onError={() => {
                  (() => {
                    ui.error = "浏览器图片加载失败，请刷新或重新连接";
                  })();
                }}
              />
            ) : !ui.state.session ? (
              <div className={appClasses("browser-screen-empty")}>
                <strong>
                  {ui.connecting ? "正在连接…" : "浏览器尚未启动"}
                </strong>
                <p>
                  {
                    "任务使用浏览器时，画面会显示在这里。需要登录或验证时，点击接管；完成后交还 Agent。"
                  }
                </p>
                <button
                  onClick={() => {
                    (() => {
                      configure();
                    })();
                  }}
                >
                  {"选择浏览器"}
                </button>
              </div>
            ) : null}
          </div>
        </section>
      </>
    ),
  };
}
