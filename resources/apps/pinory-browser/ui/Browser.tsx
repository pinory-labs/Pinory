import { text } from "./language";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import {
observable,
observableRef,
reaction,
} from "mobx";
import { Observer } from "mobx-react-lite";
import {
appClasses,
useAppController
} from "../../../extension-runtime/react-controller";
import "./Browser.css";
import { BrowserDisplayConnection } from "./display-connection.mjs";
import { detectClientEnvironment, matchObscuraProfile, obscuraProfiles } from "./client-environment.mjs";
import { browserRequest,browserTool,screenWsUrl,withBrowserLoading } from "./client.ts";

type Props = {
  projectId: string;
  active?: boolean;
} & {};
function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return <section className="browser-settings-group">
    <h3>{title}</h3>
    <div className="browser-settings-fields">{children}</div>
  </section>;
}
export default function Browser(input: Props) {
  const controller = useAppController(createBrowserController, {
    ...{},
    ...input,
  });

  return controller && <Observer>{controller.render}</Observer>;
}
function createBrowserController(props: Props) {
  const selectionKey = () => `pinory-browser:manual-account:${props.projectId}`;
  function selectedAccountKey() {
    try { return sessionStorage.getItem(selectionKey()) ?? ""; } catch { return ""; }
  }
  const mounts: Array<() => unknown> = [],
    disposers: Array<() => void> = [];
  const ui = observable(
    {
      state: { runtimes: [], tabs: [] } as any,
      viewer: "",
      error: "",
      displayNotice: undefined as Parameters<typeof text>[0] | undefined,
      busy: false,
      connecting: false,
      screen: undefined as HTMLElement | undefined,
      image: undefined as HTMLImageElement | undefined,
      address: "",
      manualAddress: "",
      composing: false,
      lifecycle: "" as "" | "open_manual" | "exit_manual",
      settings: false,
      settingsError: "",
      accounts: [] as any[],
      accountId: "default",
      accountKey: selectedAccountKey() || "project:default",
      manualAccountKey: selectedAccountKey(),
      accountScope: "project",
      newAccount: false,
      timezone: "",
      locale: "",
      viewportWidth: 1920,
      viewportHeight: 1080,
      fingerprintPlatform: "",
      obscuraProfile: "",
      obscuraStealth: true,
      obscuraPlatform: "",
      obscuraUserAgent: "",
      obscuraLatitude: "",
      obscuraLongitude: "",
      appliedDraft: "",
      hardwareConcurrency: "",
      gpuMode: "seed",
      canvasMode: "real",
      fingerprintReference: null as any,
      detected: null as any,
      settingsLoading: false,
      mode: "fingerprint",
      seed: "",
      browserPath: "",
      proxyServer: "",
      environment: null as any,
      installing: false,
      installStatus: null as { reused: boolean; version?: string } | null,
      addressEditing: false,
    },
    { screen: observableRef, image: observableRef },
  );
  const derived = observable({
    get held() {
      return ui.state.lease?.heldByCurrentPanel === true;
    },
    get manual() {
      return Boolean(ui.state.session && ui.state.session === ui.state.manualSession);
    },
    get enteringAddress() {
      return !ui.state.session || ui.composing;
    },
    get pageCrashed() {
      return (
        ui.state.runtime?.pageStatus === "crashed" ||
        ui.state.view?.crashed === true
      );
    },
    get heading() {
      return ui.state.runtime?.pageStatus === "disconnected"
        ? text("disconnectedNoRetry")
        : derived.pageCrashed
        ? text("crashedNoRetry")
        : derived.held
          ? text("youInControl")
          : ui.state.lease?.active
            ? text("anotherWindowInControl")
            : text("watching");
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
  type Scroll = { expectedSession: string; targetId: string; x: number; y: number; deltaX: number; deltaY: number };
  let queuedScroll: Scroll | undefined;
  function apply(value: any) {
    // Lease epochs belong to one browser session. A stopped or replaced
    // session must be able to clear the previous session's view and control.
    if (Object.hasOwn(value, "session") && value.session !== ui.state.session) {
      lastLeaseEpoch = -1;
      ui.address = "";
      ui.addressEditing = false;
      display.reset();
      ui.displayNotice = undefined;
    }
    const epoch = Number(value.lease?.epoch ?? 0);
    if (epoch < lastLeaseEpoch) return;
    lastLeaseEpoch = epoch;
    ui.state = { ...ui.state, ...value };
    if (value.view?.url && !ui.addressEditing) ui.address = value.view.url;
    if (display.client) display.client.viewOnly = !derived.held;
  }
  async function run(action: string, payload?: Record<string, unknown>) {
    if (action !== "wheel") queuedScroll = undefined;
    if (disposed || pendingActions >= 16 || ui.lifecycle) return;
    const input = ["pointer", "wheel", "key"].includes(action);
    const session = ui.state.session, targetId = ui.state.view?.targetId, leaseEpoch = ui.state.lease?.epoch;
    if (action === "open_manual" || action === "exit_manual") ui.lifecycle = action;
    pendingActions++;
    ui.busy = true;
    actionQueue = actionQueue
      .then(async () => {
        if (disposed) return;
        if (pollRequest) await pollRequest.catch(() => {});
        if (queuedScroll === payload) queuedScroll = undefined;
        if (input) {
          if (!derived.held || session !== ui.state.session || targetId !== ui.state.view?.targetId || leaseEpoch !== ui.state.lease?.epoch) return;
          payload = {
            ...payload,
            epoch: ui.state.view?.epoch,
            targetId, expectedSession: session,
          };
        }
        ui.error = "";
        try {
          const value = await browserRequest(
            props.projectId,
            action,
            ui.viewer,
            payload,
          );
          if (disposed) return;
          if (action === "select_session" || ui.lifecycle) lastLeaseEpoch = -1;
          apply(value);
          if (ui.lifecycle) {
            ui.composing = false;
            ui.manualAddress = "";
          }
          if (action === "select_session" || ui.lifecycle) {
            await display.connect();
          }
        } catch (e) {
          ui.error = e instanceof Error ? e.message : String(e);
        }
      })
      .finally(() => {
        if (action === "open_manual" || action === "exit_manual") ui.lifecycle = "";
        pendingActions--;
        ui.busy = pendingActions > 0;
      });
    return actionQueue;
  }
  function submitAddress() {
    if (ui.busy || !ui.viewer || (!derived.enteringAddress && !derived.held)) return;
    const input = (derived.enteringAddress ? ui.manualAddress : ui.address).trim();
    if (!input) return;
    let url: URL;
    try {
      url = new URL(/^[a-z][\w+.-]*:/i.test(input) && !/^[\w.-]+:\d+(?:[/?#]|$)/.test(input) ? input : `https://${input}`);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    } catch {
      ui.error = text("invalidAddress");
      return;
    }
    ui.addressEditing = false;
    const [accountScope, accountId] = ui.manualAccountKey.split(":");
    void run(derived.enteringAddress ? "open_manual" : "navigate", { url: url.href,
      ...(derived.enteringAddress && accountId ? { accountScope, accountId } : {}) });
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
    error: (message, code) => { ui.error = message; ui.displayNotice = code; },
  });
  async function poll() {
    if (
      !disposed &&
      ui.viewer &&
      !ui.settings &&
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
    schedulePoll();
  }
  function schedulePoll() {
    clearTimeout(timer);
    if (disposed || ui.settings || props.active === false) return;
    timer = setTimeout(
      poll,
      ui.state.display?.backend === "rfb" ? 3000 : 1000,
    );
  }
  function imagePoint(event: MouseEvent) {
    if (!ui.image || !ui.state.view?.metrics) return;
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
    return { x: Math.floor(x), y: Math.floor(y) };
  }
  function pointer(event: PointerEvent) {
    const point = imagePoint(event);
    if (!derived.held || !point) return;
    ui.screen?.focus();
    void run("pointer", { kind: "click", ...point });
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
    const point = imagePoint(event);
    if (!point) return;
    event.preventDefault();
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? ui.state.view.metrics.viewportHeight : 1;
    const dx = event.deltaX * scale, dy = event.deltaY * scale;
    const tail = queuedScroll;
    if (tail && tail.expectedSession === ui.state.session && tail.targetId === ui.state.view.targetId
      && point.x === tail.x && point.y === tail.y && Math.sign(dx) === Math.sign(tail.deltaX) && Math.sign(dy) === Math.sign(tail.deltaY)
      && Math.abs(tail.deltaX + dx) <= 3000 && Math.abs(tail.deltaY + dy) <= 3000) {
      tail.deltaX += dx; tail.deltaY += dy;
      return;
    }
    if (pendingActions >= 16 || ui.lifecycle) return;
    queuedScroll = { ...point, expectedSession: ui.state.session, targetId: ui.state.view.targetId, deltaX: dx, deltaY: dy };
    void run("wheel", queuedScroll);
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
    if (!ui.settings) {
      schedulePoll();
      return;
    }
    clearTimeout(timer);
    ui.settingsLoading = true;
    ui.settingsError = "";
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
      ui.settingsError = e instanceof Error ? e.message : String(e);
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
    ui.settingsError = "";
    const account = currentAccount();
    ui.accountId = account?.id ?? "default";
    ui.accountScope = account?.accountScope ?? "project";
    ui.mode = account?.mode ?? "fingerprint";
    ui.seed =
      account?.fingerprintSeed === undefined
        ? ""
        : String(account.fingerprintSeed);
    ui.browserPath = account?.browserPath ?? "";
    ui.proxyServer = account?.proxyServer ?? "";
    ui.timezone = account?.timezone ?? "";
    ui.locale = account?.locale ?? "zh-CN";
    ui.viewportWidth = account?.viewport?.width ?? 1920;
    ui.viewportHeight = account?.viewport?.height ?? 1080;
    ui.fingerprintPlatform = account?.fingerprintPlatform ?? "";
    ui.obscuraProfile = String(account?.obscuraProfile ?? "");
    ui.obscuraStealth = account?.obscuraStealth ?? true;
    ui.obscuraPlatform = account?.obscuraPlatform ?? "";
    ui.obscuraUserAgent = account?.obscuraUserAgent ?? "";
    ui.obscuraLatitude = String(account?.obscuraGeolocation?.latitude ?? "");
    ui.obscuraLongitude = String(account?.obscuraGeolocation?.longitude ?? "");
    ui.hardwareConcurrency = account?.hardwareConcurrency === undefined ? "" : String(account.hardwareConcurrency);
    ui.gpuMode = account?.gpuMode === "real" || account?.disableSpoofing?.includes("gpu") ? "real" : "seed";
    ui.canvasMode = account?.disableSpoofing === undefined || account.disableSpoofing.includes("canvas") ? "real" : "seed";
    ui.fingerprintReference = account?.fingerprintReference ?? null;
    ui.detected = null;
    ui.appliedDraft = "";
    ui.installStatus = null;
  }
  function createAccount() {
    ui.newAccount = true;
    chooseAccount();
    ui.accountId = "";
  }
  function applyDetected() {
    if (!accountWritable() || !ui.detected) return;
    ui.timezone = ui.detected.timezone;
    ui.viewportWidth = ui.detected.viewport.width;
    ui.viewportHeight = ui.detected.viewport.height;
    if (ui.mode === "obscura") {
      const profile = matchObscuraProfile(ui.detected);
      if (profile) ui.obscuraProfile = String(profile.id);
      ui.appliedDraft = profile ? text("obscuraDraftApplied", { profile: profile.label }) : text("obscuraDraftPartial");
      return;
    }
    ui.locale = ui.detected.locale;
    if (ui.detected.fingerprintPlatform) ui.fingerprintPlatform = ui.detected.fingerprintPlatform;
    if (Number.isInteger(ui.detected.cores) && ui.detected.cores >= 1 && ui.detected.cores <= 256) ui.hardwareConcurrency = String(ui.detected.cores);
    ui.fingerprintReference = { platform: ui.detected.platform, capturedAt: new Date().toISOString(),
      canvas: ui.detected.rendering.canvas, webgl: ui.detected.rendering.webgl };
  }
  async function save() {
    if (!accountWritable() || ui.busy) return;
    ui.busy = true;
    ui.settingsError = "";
    try {
      if (ui.newAccount && ui.accounts.some(a => a.id === ui.accountId && a.accountScope === ui.accountScope)) throw new Error(text("duplicateAccount"));
      const current = currentAccount() ?? {};
      if (ui.mode === "obscura" && Boolean(ui.obscuraLatitude) !== Boolean(ui.obscuraLongitude)) throw new Error(text("obscuraCoordinatePair"));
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
        ...(ui.mode !== "chrome" && ui.seed.trim() !== ""
          ? { fingerprintSeed: Number(ui.seed) }
          : {}),
        ...(ui.mode === "obscura" ? { obscuraProfile: ui.obscuraProfile === "" ? null : ui.obscuraProfile === "rotate" ? "rotate" : Number(ui.obscuraProfile),
          obscuraStealth: ui.obscuraStealth, obscuraPlatform: ui.obscuraPlatform || null, obscuraUserAgent: ui.obscuraUserAgent.trim() || null,
          obscuraGeolocation: ui.obscuraLatitude === "" ? null : { latitude: Number(ui.obscuraLatitude), longitude: Number(ui.obscuraLongitude) },
          ...(!current.proxyRef ? { proxyServer: ui.proxyServer.trim() } : {}) } : {}),
        browserPath: ui.browserPath,
        timezone: ui.timezone,
        locale: ui.locale,
        viewport: { width: ui.viewportWidth, height: ui.viewportHeight },
        ...(ui.mode !== "obscura" ? { fingerprintPlatform: ui.fingerprintPlatform || null,
        hardwareConcurrency: ui.hardwareConcurrency.trim() === "" ? null : Number(ui.hardwareConcurrency),
        gpuMode: ui.gpuMode,
        disableSpoofing: [...(current.disableSpoofing ?? []).filter((surface: string) => !["gpu", "canvas"].includes(surface)),
          ...(ui.canvasMode === "real" ? ["canvas"] : [])],
        fingerprintReference: ui.fingerprintReference } : {}),
        confirm: true,
      });
      ui.accountKey = ui.manualAccountKey = `${ui.accountScope}:${ui.accountId}`;
      try { sessionStorage.setItem(selectionKey(), ui.manualAccountKey); } catch { /* Sandboxed clients can still use the in-memory selection. */ }
      ui.settings = false;
      ui.error = "";
    } catch (e) {
      ui.settingsError = e instanceof Error ? e.message : String(e);
    } finally {
      ui.busy = false;
    }
  }
  async function install() {
    if (ui.environment?.runtimeCapabilities?.canInstall !== true || ui.installing) return;
    ui.installing = true;
    ui.settingsError = "";
    ui.installStatus = null;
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
      ui.installStatus = { reused: result.reused, version: result.version };
    } catch (e) {
      ui.settingsError = e instanceof Error ? e.message : String(e);
    } finally {
      ui.installing = false;
    }
  }
  mounts.push(() => {
    void withBrowserLoading(connect);
    disposers.push(reaction(
      () => props.active !== false,
      active => {
        clearTimeout(timer);
        if (active) schedulePoll();
      },
    ));
    schedulePoll();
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
                ? text("accountNameValue", { v1: String(ui.state.runtime.accountId) })
                : text("taskBrowser")}
            </span>
            <button
              title={text("accountSettings")}
              aria-label={text("accountSettings")}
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
              {text("refresh")}
            </button>
            {ui.state.session && <button
              disabled={!ui.state.session || ui.busy}
              onClick={() => {
                (() => {
                  run(derived.held ? "release_control" : "take_control");
                })();
              }}
            >
              {derived.held ? text(derived.manual ? "releaseControl" : "returnToAgent") : text("takeControl")}
            </button>}
            {derived.manual ? (
              <button disabled={ui.busy} onClick={() => { void run("exit_manual"); }}>
                {text(ui.lifecycle === "exit_manual" ? "exitingBrowser" : "exitBrowser")}
              </button>
            ) : ui.state.session && !ui.composing ? (
              <button disabled={ui.busy} onClick={() => {
                const existing = ui.state.runtimes?.some((item: any) => item.session === ui.state.manualSession);
                if (existing) void run("select_session", { session: ui.state.manualSession });
                else ui.composing = true;
              }}>{text("manualBrowser")}</button>
            ) : null}
          </header>
          {ui.state.session ? (
            <div className={appClasses("browser-screen-status")}>
              {derived.heading}
              <small>
                {ui.state.display?.backend === "rfb"
                  ? text("liveView")
                  : text("screenshotMode")}
              </small>
            </div>
          ) : null}
          {ui.state.runtimes?.length > 1 ? (
            <div className={appClasses("browser-screen-select")}>
              <select
                value={ui.state.session}
                disabled={ui.busy}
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
                    {runtime.accountId || text("browser")}
                    {" / "}
                    {runtime.sessionName || runtime.session}
                    {" · "}
                    {runtime.session.slice(1, 7)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {!ui.settings ? (
            <form
              className={appClasses("browser-screen-address")}
              onSubmit={(event) => {
                event.preventDefault();
                submitAddress();
              }}
            >
              {!derived.enteringAddress && <button
                type="button"
                disabled={!derived.held}
                onClick={() => {
                  (() => {
                    run("history", { action: "back" });
                  })();
                }}
              >
                {"‹"}
              </button>}
              <input
                value={derived.enteringAddress ? ui.manualAddress : ui.address}
                placeholder="https://example.com"
                inputMode="url"
                autoCapitalize="none"
                spellCheck={false}
                readOnly={ui.busy || (!derived.enteringAddress && !derived.held)}
                aria-label={text("webAddress")}
                onChange={(event) => {
                  if (derived.enteringAddress) ui.manualAddress = event.currentTarget.value;
                  else ui.address = event.currentTarget.value;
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
              <button disabled={!ui.viewer || ui.busy || (derived.enteringAddress ? !ui.manualAddress.trim() : !derived.held)}>
                {text(ui.lifecycle === "open_manual" ? "startingBrowser" : "goToAddress")}
              </button>
              {ui.composing && ui.state.session && <button type="button" disabled={ui.busy}
                onClick={() => { ui.composing = false; }}>{text("cancel")}</button>}
            </form>
          ) : null}
          {!ui.settings && ui.state.tabs?.length > 0 ? (
            <div className={appClasses("browser-screen-tabs")}>
              {ui.state.tabs.map((tab: { id: string; active: boolean; url?: string; title?: string }) => {
                const label = tab.title || tab.url || text("tab");
                const last = ui.state.tabs.length === 1;
                const canClose = derived.held && (!last || derived.manual);
                const target = { targetId: tab.id, expectedSession: ui.state.session };
                return <div className="browser-screen-tab" data-active={tab.active} key={tab.id}>
                  <button type="button" className="browser-screen-tab-label" aria-pressed={tab.active}
                    title={tab.url || label} onClick={() => {
                      if (!tab.active && !ui.busy) void run("switch_tab", target);
                    }}>{label}</button>
                  {canClose && <button type="button" className="browser-screen-tab-close"
                    title={text("closeTab", { v1: label })} aria-label={text("closeTab", { v1: label })}
                    disabled={ui.busy} onClick={() => { void run(last ? "exit_manual" : "close_tab", target); }}>
                    <X size={14} aria-hidden="true" />
                  </button>}
                </div>;
              })}
            </div>
          ) : null}
          {ui.error || ui.displayNotice ? (
            <div role="alert" className={appClasses("browser-screen-error")}>
              {ui.error || (ui.displayNotice && text(ui.displayNotice))}
              <button
                onClick={() => {
                  (() => {
                    connect();
                  })();
                }}
              >
                {text("reconnect")}
              </button>
            </div>
          ) : null}
          {derived.pageCrashed ? (
            <div role="alert" className={appClasses("browser-screen-error")}>
              {text("crashKeepsAccountData")}
              {derived.held
                ? text("restoreAfterCheck")
                : text("restoreAfterTakeover")}
              <button
                disabled={!derived.held || ui.busy}
                onClick={() => {
                  (() => {
                    run("history", { action: "reload" });
                  })();
                }}
              >
                {text("restorePage")}
              </button>
            </div>
          ) : null}
          {ui.settings ? (
            <div className={appClasses("browser-screen-settings")}>
              {ui.settingsLoading ? <p role="status">{text("loadingAccounts")}</p> : null}
              <SettingsGroup title={text("accountSettings")}>
              <div className="browser-screen-account-picker">
                <label>{text("account")}
                  <select value={ui.newAccount ? "new" : ui.accountKey} disabled={ui.settingsLoading || ui.busy}
                    onChange={event => {
                      ui.newAccount = event.currentTarget.value === "new";
                      ui.accountKey = event.currentTarget.value;
                      chooseAccount();
                    }}>
                    {ui.newAccount ? <option value="new">{text("newAccount")}</option> : null}
                    {ui.accounts.map(a => <option key={`${a.accountScope}:${a.id}`} value={`${a.accountScope}:${a.id}`}>
                      {a.id}{a.id === "default" ? text("defaultAccount") : ""} · {a.accountScope === "global" ? text("global") : text("project")}
                    </option>)}
                  </select>
                </label>
                <button disabled={ui.settingsLoading || ui.busy} onClick={createAccount}>{text("create")}</button>
              </div>
              {ui.newAccount ? <div className="browser-settings-pair">
                <label>{text("accountName")}<input value={ui.accountId} maxLength={64} placeholder={text("accountNameHint")}
                  onChange={event => { ui.accountId = event.currentTarget.value; }} /></label>
                <label>{text("accountStorage")}<select value={ui.accountScope} onChange={event => { ui.accountScope = event.currentTarget.value; }}>
                  <option value="project">{text("currentProject")}</option>
                  {ui.environment?.accountCapabilities?.globalWritable ? <option value="global">{text("global")}</option> : null}
                </select></label>
              </div> : null}
              {!accountWritable() ? <p>{text("sharedAccountReadOnly")}</p> : null}
              </SettingsGroup>
              <fieldset disabled={!accountWritable() || ui.settingsLoading || ui.busy || ui.installing}>
              <SettingsGroup title={text("browser")}>
              <label>
                {text("browserChoice")}
                <select
                  value={ui.mode ?? ""}
                  onChange={(event) => {
                    (() => {
                      ui.mode = event.currentTarget.value as typeof ui.mode;
                      ui.appliedDraft = "";
                      ui.browserPath = currentAccount()?.mode === ui.mode ? currentAccount()?.browserPath ?? "" : "";
                      ui.installStatus = null;
                    })();
                  }}
                >
                  <option value="fingerprint">
                    {text("fingerprintBrowser")}
                  </option>
                  <option value="chrome">{text("standardBrowser")}</option>
                  <option value="obscura">Obscura</option>
                </select>
              </label>
              <label className="browser-settings-wide">
                {text("browserPath")}
                <input value={ui.browserPath ?? ""}
                  placeholder={ui.mode === "obscura" ? "obscura / obscura.exe" : text("browserPathHint")}
                  onChange={event => { ui.browserPath = event.currentTarget.value; }} />
              </label>
              </SettingsGroup>
              {ui.mode !== "chrome" ? <SettingsGroup title={text("deviceIdentity")}>
                <label>
                  {text("fingerprintSeed")}
                  <input
                    value={ui.seed ?? ""}
                    inputMode="numeric"
                    placeholder={text("fingerprintSeedHint")}
                    onChange={(event) => {
                      (() => {
                        ui.seed = event.currentTarget.value as typeof ui.seed;
                      })();
                    }}
                  />
                </label>
              {ui.mode === "obscura" ? <>
                <label>{text("obscuraProfile")}
                <select value={ui.obscuraProfile} onChange={event => { ui.obscuraProfile = event.currentTarget.value; }}>
                  <option value="">{text("obscuraDefault")}</option>
                  <option value="rotate">{text("obscuraRotate")}</option>
                  {obscuraProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
                </select></label>
                <label>{text("obscuraPlatform")}<select value={ui.obscuraPlatform} onChange={event => { ui.obscuraPlatform = event.currentTarget.value; }}>
                  <option value="">{text("obscuraDefault")}</option><option value="host">{text("runtimeEnvironment")}</option>
                  <option value="windows">Windows</option><option value="macos">macOS</option><option value="linux">Linux</option>
                </select></label>
                <label className="browser-settings-toggle"><input type="checkbox" checked={ui.obscuraStealth} onChange={event => { ui.obscuraStealth = event.currentTarget.checked; }} />{text("obscuraStealth")}</label>
                <label className="browser-settings-wide">User-Agent<input value={ui.obscuraUserAgent} maxLength={512} placeholder={text("obscuraDefault")} onChange={event => { ui.obscuraUserAgent = event.currentTarget.value; }} /></label>
              </> : null}
              {ui.mode === "fingerprint" ? <div className="browser-settings-pair">
                <label>{text("fingerprintPlatform")}<select value={ui.fingerprintPlatform} onChange={event => { ui.fingerprintPlatform = event.currentTarget.value; }}>
                  <option value="">{text("runtimeEnvironment")}</option><option value="windows">Windows</option><option value="macos">macOS</option><option value="linux">Linux</option>
                </select></label>
                <label>{text("cpuCores")}<input type="number" min={1} max={256} value={ui.hardwareConcurrency} placeholder={text("useSeed")}
                  onChange={event => { ui.hardwareConcurrency = event.currentTarget.value; }} /></label>
              </div> : null}
              {ui.mode === "fingerprint" ? <>
                <div className="browser-settings-pair">
                  <label>GPU / WebGL<select aria-label="GPU / WebGL" value={ui.gpuMode} onChange={event => { ui.gpuMode = event.currentTarget.value; }}>
                    <option value="seed">{text("useFixedSeed")}</option><option value="real">{text("useRuntimeValues")}</option>
                  </select></label>
                  <label>Canvas<select aria-label="Canvas" aria-describedby={ui.canvasMode === "seed" ? "browser-canvas-risk" : undefined}
                    className={ui.canvasMode === "seed" ? "browser-screen-risk-input" : undefined}
                    value={ui.canvasMode} onChange={event => { ui.canvasMode = event.currentTarget.value; }}>
                    <option value="seed">{text("useFixedSeed")}</option><option value="real">{text("useRuntimeValues")}</option>
                  </select></label>
                </div>
                <p>{text("renderingOptionsHint")}</p>
                {ui.canvasMode === "seed" ? <p id="browser-canvas-risk" className="browser-screen-risk-note" role="note">{text("canvasRisk")}</p> : null}
                {ui.fingerprintReference ? <p>{text("deviceReference", { platform: ui.fingerprintReference.platform || text("unknownDevice"), gpu: ui.fingerprintReference.webgl?.renderer || text("notAvailable"), canvas: ui.fingerprintReference.canvas?.hash || text("notAvailable") })}</p> : null}
              </> : null}
              </SettingsGroup> : null}
              <SettingsGroup title={text("regionNetwork")}>
              {ui.mode === "obscura" && !currentAccount()?.proxyRef ? <label className="browser-settings-wide">{text("accountProxy")}
                <input value={ui.proxyServer} placeholder="http://host:port" onChange={event => { ui.proxyServer = event.currentTarget.value; }} />
              </label> : null}
                {ui.mode !== "obscura" ? <label>{text("browserLanguage")}<input value={ui.locale} onChange={event => { ui.locale = event.currentTarget.value; }} /></label> : null}
                <label>{text("timeZone")}<input value={ui.timezone} placeholder="Asia/Shanghai" onChange={event => { ui.timezone = event.currentTarget.value; }} /></label>
                {ui.mode === "obscura" ? <div className="browser-settings-pair">
                  <label>{text("obscuraLatitude")}<input type="number" min={-90} max={90} step="any" value={ui.obscuraLatitude} onChange={event => { ui.obscuraLatitude = event.currentTarget.value; }} /></label>
                  <label>{text("obscuraLongitude")}<input type="number" min={-180} max={180} step="any" value={ui.obscuraLongitude} onChange={event => { ui.obscuraLongitude = event.currentTarget.value; }} /></label>
                </div> : null}
              </SettingsGroup>
              <SettingsGroup title={text("windowSize")}>
                <label>{text("windowWidth")}<input type="number" min={320} max={7680} value={ui.viewportWidth}
                  onChange={event => { ui.viewportWidth = Number(event.currentTarget.value); }} /></label>
                <label>{text("windowHeight")}<input type="number" min={240} max={4320} value={ui.viewportHeight}
                  onChange={event => { ui.viewportHeight = Number(event.currentTarget.value); }} /></label>
              </SettingsGroup>
              </fieldset>
              <div className="browser-screen-environment">
                <button disabled={ui.settingsLoading} onClick={() => { ui.detected = detectClientEnvironment(); ui.appliedDraft = ""; }}>{text("detectBrowserEnvironment")}</button>
                {ui.detected ? <>
                  <dl>
                    <dt>{text("currentDevice")}</dt><dd>{text("detectedDevice", { platform: ui.detected.platform || text("unknown"), cores: ui.detected.cores ?? "?", memory: ui.detected.memoryGiB ? `${ui.detected.memoryGiB} GiB` : text("memoryUnavailable") })}</dd>
                    <dt>{text("localeAndTimeZone")}</dt><dd>{ui.detected.locale} · {ui.detected.timezone}</dd>
                    <dt>{text("screen")}</dt><dd>{ui.detected.screen.width} × {ui.detected.screen.height} · {ui.detected.screen.pixelRatio}×</dd>
                    <dt>{text("browser")}</dt><dd>{ui.detected.userAgent}</dd>
                    <dt>GPU / WebGL</dt><dd>{ui.detected.rendering.webgl?.renderer || text("browserDataUnavailable")}</dd>
                    <dt>{text("canvasSample")}</dt><dd>{ui.detected.rendering.canvas?.hash || text("browserDataUnavailable")}</dd>
                  </dl>
                  <p>{text(ui.mode === "obscura" ? "obscuraDetectedReuseHint" : "detectedReuseHint")}</p>
                  <button disabled={!accountWritable() || ui.busy || ui.installing} onClick={applyDetected}>{text("applyToAccountDraft")}</button>
                  {ui.appliedDraft ? <p role="status">{ui.appliedDraft}</p> : null}
                </> : <p>{text("detectOnDemandHint")}</p>}
              </div>
              <p>{text("accountChangesHint")}</p>
              {ui.environment ? <p role="status">
                {text("runtimeStatus", { platform: `${ui.environment.platform}-${ui.environment.arch}`, status:
                  ui.browserPath.trim() ? text("customPathStatus") : (ui.mode === "fingerprint" ? ui.environment.fingerprintChromium : ui.environment[ui.mode])?.available
                    ? text("browserReady", { v1: String(ui.mode === "fingerprint" ? ` · ${ui.environment.fingerprintChromium.version}` : "") })
                    : ui.environment.fingerprintChromium?.status === "unusable-installation" && ui.mode === "fingerprint"
                      ? text("unusableBrowser")
                      : text("missingBrowser")
                })}
              </p> : null}
              {ui.environment && ui.mode !== "obscura" ? <p>
                {ui.mode === "fingerprint"
                  ? text("fingerprintVersion", { v1: String(ui.environment.fingerprintChromium?.availableVersion ?? text("unsupportedPlatform")) })
                  : text("standardBrowserRelease", { v1: String(ui.environment.managedChromium?.browserVersion ? text("installedVersion", { version: ui.environment.managedChromium.browserVersion }) : "") })}
                {ui.environment.runtimeCapabilities?.canInstall !== true ? ` ${ui.environment.runtimeCapabilities?.reason ?? text("browserInstallForbidden")}` : ` ${text(ui.mode === "fingerprint" ? "fingerprintUpdateHint" : "browserUpdateHint")}`}
              </p> : null}
              <div className="browser-screen-account-actions">
                {ui.mode !== "obscura" ? <button disabled={ui.environment?.runtimeCapabilities?.canInstall !== true || ui.installing || ui.busy || ui.settingsLoading || Boolean(ui.browserPath.trim()) || (ui.mode === "fingerprint" ? ui.environment?.fingerprintChromium?.status === "unsupported-platform" || ui.environment?.fingerprintChromium?.available : ui.environment?.managedChromium?.supported === false)}
                  onClick={() => { void install(); }}>
                  {ui.installing ? text("installing") : ui.mode === "chrome"
                    ? ui.environment?.managedChromium?.available ? text("checkForUpdate") : text("installStableBrowser")
                    : ui.environment?.fingerprintChromium?.available ? text("requiredVersionInstalled")
                      : ui.environment?.fingerprintChromium?.checked?.some((item: any) => item.versions?.length) ? text("updateToRequiredVersion") : text("installRequiredBrowser")}
                </button> : null}
                <button disabled={ui.busy || ui.installing || ui.settingsLoading || !accountWritable() || !ui.accountId.trim()}
                  onClick={() => { void save(); }}>{text("save")}</button>
              </div>
              {ui.settingsError ? <div role="alert" className={appClasses("browser-screen-error")}>{ui.settingsError}</div> : null}
              {ui.installStatus ? <p role="status">{text(ui.installStatus.reused ? "channelUpToDate" : "installed")}{ui.installStatus.version && ` · ${ui.installStatus.version}`}</p> : null}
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
                alt={text("currentBrowserScreen")}
                onPointerUp={(event) => {
                  (() => {
                    pointer(event as unknown as PointerEvent);
                  })();
                }}
                onError={() => {
                  (() => {
                    ui.error = text("browserImageFailed");
                  })();
                }}
              />
            ) : ui.state.display?.backend !== "rfb" && !ui.state.view ? (
              <div className={appClasses("browser-screen-empty")}>
                <strong>
                  {ui.state.starting ? text("startingBrowser") : ui.connecting ? text("connecting") : ui.state.runtime?.pageStatus === "disconnected" ? text("browserDisconnected") : text("browserNotStarted")}
                </strong>
                <p>
                  {
                    ui.state.session ? ui.state.message : text("taskBrowserHint")
                  }
                </p>
                <button
                  onClick={() => {
                    (() => {
                      configure();
                    })();
                  }}
                >
                  {text("chooseBrowser")}
                </button>
              </div>
            ) : null}
          </div>
        </section>
      </>
    ),
  };
}
