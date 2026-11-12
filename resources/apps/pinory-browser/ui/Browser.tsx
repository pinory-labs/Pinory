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
import { BrowserDisplayConnection } from "./display-connection.mjs";
import { detectClientEnvironment } from "./client-environment.mjs";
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
      accountKey: "project:default",
      accountScope: "project",
      newAccount: false,
      timezone: "",
      locale: "",
      viewportWidth: 1920,
      viewportHeight: 1080,
      fingerprintPlatform: "",
      hardwareConcurrency: "",
      gpuMode: "seed",
      canvasMode: "real",
      fingerprintReference: null as any,
      detected: null as any,
      settingsLoading: false,
      mode: "fingerprint",
      seed: "",
      browserPath: "",
      environment: null as any,
      installing: false,
      installStatus: "",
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
      return ui.state.runtime?.pageStatus === "disconnected"
        ? "浏览器连接已断开 · 任务未自动重跑"
        : derived.pageCrashed
        ? "页面已崩溃 · 任务未自动重跑"
        : derived.held
          ? "你正在操作 · Agent 已暂停"
          : ui.state.lease?.active
            ? "另一个窗口正在操作"
            : "正在观看 · Agent 可以继续";
    },
  });
  let disposed = false,
    polling = false,
    timer: ReturnType<typeof setTimeout>,
    renewTimer: ReturnType<typeof setInterval>,
    generation = 0,
    lastLeaseEpoch = -1;
  let actionQueue = Promise.resolve(),
    pollRequest: Promise<any> | undefined,
    pendingActions = 0,
    keyTimer: ReturnType<typeof setTimeout>;
  const pendingKeys: Record<string, unknown>[] = [];
  function apply(value: any) {
    // Lease epochs belong to one browser session. A stopped or replaced
    // session must be able to clear the previous session's view and control.
    if (Object.hasOwn(value, "session") && value.session !== ui.state.session) lastLeaseEpoch = -1;
    const epoch = Number(value.lease?.epoch ?? 0);
    if (epoch < lastLeaseEpoch) return;
    lastLeaseEpoch = epoch;
    ui.state = { ...ui.state, ...value };
    if (value.view?.url && !ui.addressEditing) ui.address = value.view.url;
    if (display.client) display.client.viewOnly = !derived.held;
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
            await display.connect();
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
    if (!props.projectId || disposed || ui.connecting) return;
    ui.connecting = true;
    ui.error = "";
    const seq = ++generation;
    try {
      display.reset();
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
      await display.connect(value.ticket);
    } catch (e) {
      if (!disposed && seq === generation) ui.error = e instanceof Error ? e.message : String(e);
    } finally {
      if (seq === generation) ui.connecting = false;
    }
  }
  const display = new BrowserDisplayConnection({
    target: () => ui.state.display?.backend === "rfb" ? ui.screen : undefined,
    ticket: async () => (await browserRequest(props.projectId, "ticket", ui.viewer)).ticket,
    url: screenWsUrl,
    load: async () => {
      // @ts-ignore noVNC publishes ES modules without TypeScript declarations.
      return (await import("@novnc/novnc")).default;
    },
    ready: (client: any) => {
      client.scaleViewport = true;
      client.resizeSession = false;
      client.viewOnly = !derived.held;
      client.focusOnClick = true;
      client.qualityLevel = 7;
    },
    error: (message: string) => { ui.error = message; },
  });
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
        await display.ensure();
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
    if (!derived.held || !display.client) return;
    const text = event.clipboardData?.getData("text");
    if (text) {
      event.preventDefault();
      display.client.clipboardPasteFrom(text);
    }
  }
  async function configure() {
    ui.settings = !ui.settings;
    if (!ui.settings) return;
    ui.settingsLoading = true;
    ui.error = "";
    try {
      await loadAccounts();
      ui.newAccount = ui.accounts.length === 0;
      if (!ui.accounts.some(a => `${a.accountScope}:${a.id}` === ui.accountKey)) {
        const first = ui.accounts.find(a => a.id === "default") ?? ui.accounts[0];
        ui.accountKey = first ? `${first.accountScope}:${first.id}` : "project:default";
      }
      chooseAccount();
    } catch (e) {
      ui.error = String(e);
    } finally {
      ui.settingsLoading = false;
    }
  }
  async function loadAccounts() {
    const [environment, result] = await Promise.all([
      browserTool(props.projectId, "browser_environment"),
      browserTool(props.projectId, "account_list", { includeShadowed: true }),
    ]);
    ui.environment = environment;
    ui.accounts = (result.accounts ?? result.items ?? []).filter((account: any) => account.accountScope !== "global" || environment.accountCapabilities?.globalReadable !== false);
  }
  function currentAccount() {
    return ui.newAccount ? undefined : ui.accounts.find(a => `${a.accountScope}:${a.id}` === ui.accountKey);
  }
  function accountWritable() {
    return ui.accountScope !== "global" || ui.environment?.accountCapabilities?.globalWritable === true;
  }
  function chooseAccount() {
    const account = currentAccount();
    ui.accountId = account?.id ?? "default";
    ui.accountScope = account?.accountScope ?? "project";
    ui.mode = account?.mode ?? "fingerprint";
    ui.seed =
      account?.fingerprintSeed === undefined
        ? ""
        : String(account.fingerprintSeed);
    ui.browserPath = account?.browserPath ?? "";
    ui.timezone = account?.timezone ?? "";
    ui.locale = account?.locale ?? "zh-CN";
    ui.viewportWidth = account?.viewport?.width ?? 1920;
    ui.viewportHeight = account?.viewport?.height ?? 1080;
    ui.fingerprintPlatform = account?.fingerprintPlatform ?? "";
    ui.hardwareConcurrency = account?.hardwareConcurrency === undefined ? "" : String(account.hardwareConcurrency);
    ui.gpuMode = account?.gpuMode === "real" || account?.disableSpoofing?.includes("gpu") ? "real" : "seed";
    ui.canvasMode = account?.disableSpoofing === undefined || account.disableSpoofing.includes("canvas") ? "real" : "seed";
    ui.fingerprintReference = account?.fingerprintReference ?? null;
    ui.detected = null;
    ui.installStatus = "";
  }
  function createAccount() {
    ui.newAccount = true;
    chooseAccount();
    ui.accountId = "";
  }
  function applyDetected() {
    if (!accountWritable() || !ui.detected) return;
    ui.timezone = ui.detected.timezone;
    ui.locale = ui.detected.locale;
    ui.viewportWidth = ui.detected.viewport.width;
    ui.viewportHeight = ui.detected.viewport.height;
    if (ui.detected.fingerprintPlatform) ui.fingerprintPlatform = ui.detected.fingerprintPlatform;
    if (Number.isInteger(ui.detected.cores) && ui.detected.cores >= 1 && ui.detected.cores <= 256) ui.hardwareConcurrency = String(ui.detected.cores);
    ui.fingerprintReference = { platform: ui.detected.platform, capturedAt: new Date().toISOString(),
      canvas: ui.detected.rendering.canvas, webgl: ui.detected.rendering.webgl };
  }
  async function save() {
    if (!accountWritable() || ui.busy) return;
    ui.busy = true;
    try {
      if (ui.newAccount && ui.accounts.some(a => a.id === ui.accountId && a.accountScope === ui.accountScope)) throw new Error("这个范围内已有同名账号，请选择已有账号或换一个名称。");
      const current = currentAccount() ?? {};
      const allowed = [
        "profileName",
        "timezone",
        "locale",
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
        accountScope: ui.accountScope,
        mode: ui.mode,
        ...(ui.mode === "fingerprint" && ui.seed.trim() !== ""
          ? { fingerprintSeed: Number(ui.seed) }
          : {}),
        browserPath: ui.browserPath,
        timezone: ui.timezone,
        locale: ui.locale,
        viewport: { width: ui.viewportWidth, height: ui.viewportHeight },
        fingerprintPlatform: ui.fingerprintPlatform || null,
        hardwareConcurrency: ui.hardwareConcurrency.trim() === "" ? null : Number(ui.hardwareConcurrency),
        gpuMode: ui.gpuMode,
        disableSpoofing: [...(current.disableSpoofing ?? []).filter((surface: string) => !["gpu", "canvas"].includes(surface)),
          ...(ui.canvasMode === "real" ? ["canvas"] : [])],
        fingerprintReference: ui.fingerprintReference,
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
    if (ui.environment?.runtimeCapabilities?.canInstall !== true || ui.installing) return;
    ui.installing = true;
    ui.error = "";
    ui.installStatus = "";
    try {
      const result = await browserTool(
        props.projectId,
        ui.mode === "fingerprint" ? "fingerprint_install" : "browser_install",
        { confirm: true },
      );
      ui.environment = await browserTool(
        props.projectId,
        "browser_environment",
      );
      ui.installStatus = `${result.reused ? "已是当前渠道版本" : "已安装"}${result.version ? ` ${result.version}` : ""}。`;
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
    display.dispose();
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
              {ui.settingsLoading ? <p role="status">正在读取账号与运行环境…</p> : null}
              <div className="browser-screen-account-picker">
                <label>账号
                  <select value={ui.newAccount ? "new" : ui.accountKey} disabled={ui.settingsLoading || ui.busy}
                    onChange={event => {
                      ui.newAccount = event.currentTarget.value === "new";
                      ui.accountKey = event.currentTarget.value;
                      chooseAccount();
                    }}>
                    {ui.newAccount ? <option value="new">新建账号</option> : null}
                    {ui.accounts.map(a => <option key={`${a.accountScope}:${a.id}`} value={`${a.accountScope}:${a.id}`}>
                      {a.id}{a.id === "default" ? "（默认）" : ""} · {a.accountScope === "global" ? "全局" : "项目"}
                    </option>)}
                  </select>
                </label>
                <button disabled={ui.settingsLoading || ui.busy} onClick={createAccount}>新建</button>
              </div>
              {ui.newAccount ? <div className="browser-screen-account-picker">
                <label>账号名称<input value={ui.accountId} maxLength={64} placeholder="英文、数字、点、下划线或连字符"
                  onChange={event => { ui.accountId = event.currentTarget.value; }} /></label>
                <label>保存位置<select value={ui.accountScope} onChange={event => { ui.accountScope = event.currentTarget.value; }}>
                  <option value="project">当前项目</option>
                  {ui.environment?.accountCapabilities?.globalWritable ? <option value="global">全局</option> : null}
                </select></label>
              </div> : null}
              {!accountWritable() ? <p>此全局账号可正常使用。修改配置请切换到有本机权限的项目；也可新建项目账号。</p> : null}
              <fieldset disabled={!accountWritable() || ui.settingsLoading || ui.busy || ui.installing}>
              <label>
                {"使用哪个浏览器"}
                <select
                  value={ui.mode ?? ""}
                  onChange={(event) => {
                    (() => {
                      ui.mode = event.currentTarget.value as typeof ui.mode;
                      ui.installStatus = "";
                    })();
                  }}
                >
                  <option value="fingerprint">
                    {"fingerprint-chromium（固定指纹）"}
                  </option>
                  <option value="chrome">{"普通浏览器（Chromium / Chrome）"}</option>
                </select>
              </label>
              {ui.mode === "fingerprint" ? (
                <label>
                  {"固定指纹 seed"}
                  <input
                    value={ui.seed ?? ""}
                    inputMode="numeric"
                    placeholder="留空自动生成；已有账号保持原值"
                    onChange={(event) => {
                      (() => {
                        ui.seed = event.currentTarget.value as typeof ui.seed;
                      })();
                    }}
                  />
                </label>
              ) : null}
              {ui.mode === "fingerprint" ? <div className="browser-screen-account-picker">
                <label>指纹系统<select value={ui.fingerprintPlatform} onChange={event => { ui.fingerprintPlatform = event.currentTarget.value; }}>
                  <option value="">跟随执行环境</option><option value="windows">Windows</option><option value="macos">macOS</option><option value="linux">Linux</option>
                </select></label>
                <label>CPU 核数<input type="number" min={1} max={256} value={ui.hardwareConcurrency} placeholder="跟随 seed"
                  onChange={event => { ui.hardwareConcurrency = event.currentTarget.value; }} /></label>
              </div> : null}
              {ui.mode === "fingerprint" ? <>
                <div className="browser-screen-account-picker">
                  <label>GPU / WebGL<select aria-label="GPU / WebGL" value={ui.gpuMode} onChange={event => { ui.gpuMode = event.currentTarget.value; }}>
                    <option value="seed">按固定 seed 伪装</option><option value="real">使用运行端真实值</option>
                  </select></label>
                  <label>Canvas<select aria-label="Canvas" aria-describedby={ui.canvasMode === "seed" ? "browser-canvas-risk" : undefined}
                    className={ui.canvasMode === "seed" ? "browser-screen-risk-input" : undefined}
                    value={ui.canvasMode} onChange={event => { ui.canvasMode = event.currentTarget.value; }}>
                    <option value="seed">按固定 seed 伪装</option><option value="real">使用运行端真实值</option>
                  </select></label>
                </div>
                <p>两项独立选择，不自动替你切换。真实值来自浏览器运行的电脑或 NAS；当前内核不支持导入另一台设备的完整 GPU / Canvas 指纹。</p>
                {ui.canvasMode === "seed" ? <p id="browser-canvas-risk" className="browser-screen-risk-note" role="note">Canvas 伪装存在页面崩溃风险。配套指纹 Chromium 150.0.7871.186 已确认在部分像素读取操作中崩溃；遇到此问题可选择运行端真实值，系统不会自动切换。</p> : null}
                {ui.fingerprintReference ? <p>已保存设备参考：{ui.fingerprintReference.platform || "未知设备"} · GPU {ui.fingerprintReference.webgl?.renderer || "未公开"} · Canvas {ui.fingerprintReference.canvas?.hash || "未公开"}。参考数据不改变渲染结果。</p> : null}
              </> : null}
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
              <div className="browser-screen-account-picker">
                <label>语言<input value={ui.locale} onChange={event => { ui.locale = event.currentTarget.value; }} /></label>
                <label>时区<input value={ui.timezone} placeholder="Asia/Shanghai" onChange={event => { ui.timezone = event.currentTarget.value; }} /></label>
              </div>
              <div className="browser-screen-account-picker">
                <label>窗口宽度<input type="number" min={320} max={7680} value={ui.viewportWidth}
                  onChange={event => { ui.viewportWidth = Number(event.currentTarget.value); }} /></label>
                <label>窗口高度<input type="number" min={240} max={4320} value={ui.viewportHeight}
                  onChange={event => { ui.viewportHeight = Number(event.currentTarget.value); }} /></label>
              </div>
              </fieldset>
              <div className="browser-screen-environment">
                <button disabled={ui.settingsLoading} onClick={() => { ui.detected = detectClientEnvironment(); }}>探测当前浏览器环境</button>
                {ui.detected ? <>
                  <dl>
                    <dt>当前设备</dt><dd>{ui.detected.platform || "未知"} · {ui.detected.cores ?? "?"} 核 · {ui.detected.memoryGiB ? `${ui.detected.memoryGiB} GiB` : "内存未公开"}</dd>
                    <dt>语言 / 时区</dt><dd>{ui.detected.locale} · {ui.detected.timezone}</dd>
                    <dt>屏幕</dt><dd>{ui.detected.screen.width} × {ui.detected.screen.height} · {ui.detected.screen.pixelRatio}×</dd>
                    <dt>浏览器</dt><dd>{ui.detected.userAgent}</dd>
                    <dt>GPU / WebGL</dt><dd>{ui.detected.rendering.webgl?.renderer || "浏览器未公开"}</dd>
                    <dt>Canvas 样本</dt><dd>{ui.detected.rendering.canvas?.hash || "浏览器未公开"}</dd>
                  </dl>
                  <p>可复用语言、时区、屏幕尺寸、桌面系统标识和 CPU 核数。GPU / Canvas 样本保存为设备参考；渲染策略由你单独选择，seed、代理和登录状态保持不变。</p>
                  <button disabled={!accountWritable() || ui.busy || ui.installing} onClick={applyDetected}>应用到当前账号草稿</button>
                </> : <p>按需探测正在访问 Pinory 的浏览器，仅在当前页面显示；点击应用并保存后才写入账号配置。</p>}
              </div>
              <p>账号保留原 Profile、登录状态和代理。修改配置在任务结束后启动的新会话生效。</p>
              {ui.environment ? <p role="status">
                执行环境：{ui.environment.platform}-{ui.environment.arch} · {
                  ui.browserPath.trim() ? "已指定程序路径，启动时检查。" : (ui.mode === "fingerprint" ? ui.environment.fingerprintChromium : ui.environment.chrome)?.available
                    ? `浏览器已就绪${ui.mode === "fingerprint" ? ` · ${ui.environment.fingerprintChromium.version}` : ""}`
                    : ui.environment.fingerprintChromium?.status === "unusable-installation" && ui.mode === "fingerprint"
                      ? "发现浏览器目录但当前环境无法使用，请检查版本、权限和挂载。"
                      : "当前执行环境未发现可用程序，请先核对路径与挂载。"
                }
              </p> : null}
              {ui.environment ? <p>
                {ui.mode === "fingerprint"
                  ? `指纹浏览器配套版本：${ui.environment.fingerprintChromium?.availableVersion ?? "当前平台不支持"}。`
                  : `普通模式使用 Google 官方 Chrome for Testing 稳定版（Chromium 内核）${ui.environment.managedChromium?.browserVersion ? `，已安装 ${ui.environment.managedChromium.browserVersion}` : ""}；电脑上自行安装的 Google Chrome 由原安装方式更新。`}
                {ui.environment.runtimeCapabilities?.canInstall !== true ? ` ${ui.environment.runtimeCapabilities?.reason ?? "当前项目没有安装或更新浏览器的本机权限。"}` : ui.mode === "fingerprint" ? " 指纹版本随浏览器 App 发布更新，不在后台检查或下载。" : " 仅主动安装或更新时检查官方稳定渠道；正在运行的任务保持原版本。"}
              </p> : null}
              <div className="browser-screen-account-actions">
                <button disabled={ui.environment?.runtimeCapabilities?.canInstall !== true || ui.installing || ui.busy || ui.settingsLoading || Boolean(ui.browserPath.trim()) || (ui.mode === "fingerprint" ? ui.environment?.fingerprintChromium?.status === "unsupported-platform" || ui.environment?.fingerprintChromium?.available : ui.environment?.managedChromium?.supported === false)}
                  onClick={() => { void install(); }}>
                  {ui.installing ? "正在检查并安装…" : ui.mode === "chrome"
                    ? ui.environment?.managedChromium?.available ? "检查并更新" : "安装稳定版浏览器"
                    : ui.environment?.fingerprintChromium?.available ? "已是配套版本"
                      : ui.environment?.fingerprintChromium?.checked?.some((item: any) => item.versions?.length) ? "更新至配套版本" : "安装配套浏览器"}
                </button>
                <button disabled={ui.busy || ui.installing || ui.settingsLoading || !accountWritable() || !ui.accountId.trim()}
                  onClick={() => { void save(); }}>保存</button>
              </div>
              {ui.installStatus ? <p role="status">{ui.installStatus}</p> : null}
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
            ) : ui.state.display?.backend !== "rfb" && !ui.state.view ? (
              <div className={appClasses("browser-screen-empty")}>
                <strong>
                  {ui.state.starting ? "正在启动浏览器…" : ui.connecting ? "正在连接…" : ui.state.runtime?.pageStatus === "disconnected" ? "浏览器连接已断开" : "浏览器尚未启动"}
                </strong>
                <p>
                  {
                    ui.state.session ? ui.state.message : "任务使用浏览器时，画面会显示在这里。需要登录或验证时，点击接管；完成后交还 Agent。"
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
