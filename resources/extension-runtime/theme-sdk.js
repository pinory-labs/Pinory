// Runs only in the opaque theme frame. No framework, network or host DOM access.
(() => {
  "use strict";
  function start(event) {
    if (event.source !== parent.parent || event.data?.type !== "pinory:theme" || event.ports.length !== 1) return;
    window.removeEventListener("message", start);
    const port = event.ports[0];
    const send = port.postMessage.bind(port);
    const listeners = new Set();
    let snapshot = event.data.snapshot;
    let inset = event.data.inset;
    function fitViewport(origin) {
      inset = origin;
      const root = document.documentElement;
      root.style.position = "absolute";
      root.style.setProperty("--pinory-safe-bottom", `${inset.bottom}px`);
      root.style.inset = `${inset.y}px 0 var(--pinory-safe-bottom) ${inset.x}px`;
    }
    let lastLayout, scheduled, activated, rescan = true;
    const activate = e => {
      if (!e.isTrusted || e.type === "keydown" && e.repeat) return;
      activated = e;
      setTimeout(() => { if (activated === e) activated = undefined; }, 0);
    };
    for (const type of ["click", "keydown", "pointerup", "pointerover", "change", "input", "drop"]) addEventListener(type, activate, true);
    const invoke = (command, id = "", options) => {
      if (!activated || (activated.type === "input" || activated.type === "pointerover") && command !== "sessions.browse" ||
          activated.type === "drop" && command !== "app.move") return false;
      activated = undefined;
      send({ type: "invoke", command, id, options });
      return true;
    };
    const urls = new Map();
    const requested = new Set();
    const queue = [];
    function requestImages() {
      send({ type: "images", keys: queue.splice(0, 64) });
      if (queue.length) requestAnimationFrame(requestImages);
    }
    const image = (name, blob) => {
      if (urls.has(name)) URL.revokeObjectURL(urls.get(name));
      if (blob) urls.set(name, URL.createObjectURL(blob));
      else urls.delete(name);
    };
    for (const [name, blob] of Object.entries(event.data.images)) image(name, blob);
    function publishLayout() {
      scheduled = undefined;
      if (rescan) observe();
      const boxes = [];
      for (const node of elements) {
        const { x, y, width, height } = node.getBoundingClientRect();
        if (width && height && getComputedStyle(node).visibility !== "hidden")
          boxes.push([node.dataset.pinoryView ?? "", x - inset.x, y - inset.y, width, height, Number(node.dataset.pinoryLayer) || 0]);
        if (boxes.length > 96) break;
      }
      const key = JSON.stringify(boxes);
      if (key === lastLayout) return;
      lastLayout = key;
      send({ type: "layout", boxes });
    }
    const layout = () => { scheduled ??= requestAnimationFrame(publishLayout); };
    const resize = new ResizeObserver(layout);
    let elements = new Set();
    function observe() {
      const next = new Set(document.querySelectorAll("[data-pinory-view],[data-pinory-cover]"));
      for (const node of elements) if (!next.has(node)) resize.unobserve(node);
      for (const node of next) if (!elements.has(node)) resize.observe(node);
      elements = next;
      rescan = false;
    }
    const trace = new MutationObserver(changes => {
      rescan ||= changes.some(change => change.type === "childList" || change.attributeName === "data-pinory-view" || change.attributeName === "data-pinory-cover");
      layout();
    });
    const api = {
      version: 1, snapshot: () => snapshot,
      subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); },
      watch(keys, callback) {
        const fields = new Set(keys);
        return api.subscribe((value, event) => {
          if (event.type === "snapshot" && Object.keys(event.changes).some(key => fields.has(key))) callback(value, event);
        });
      },
      t: key => snapshot.messages[key] ?? key,
      image(name) {
        if ((name.startsWith("icon:") || name === "brand") && !requested.has(name)) {
          requested.add(name);
          if (queue.push(name) === 1) requestAnimationFrame(requestImages);
        }
        return urls.get(name);
      },
      views: {
        mount(name, element, layer = 0) {
          element.dataset.pinoryView = name;
          element.dataset.pinoryLayer = String(layer);
          return () => { delete element.dataset.pinoryView; delete element.dataset.pinoryLayer; };
        },
        layout, show: id => invoke("show", id), close: id => invoke("close", id),
      },
      apps: {
        list: () => snapshot.apps, open: id => invoke("app", id), pin: id => invoke("pin", id),
        reorder: (id, target) => invoke("app.move", id, { target }),
        tabs: () => snapshot.tabs, select: id => invoke("app.select", id), close: id => invoke("app.close", id),
        action: (id, action) => invoke("app.action", id, { action }),
        launcher: () => snapshot.launcher, view: mode => invoke("app.view", mode),
        expand: expanded => invoke("app.expand", "", { expanded }),
        showAll: all => invoke("app.all", "", { all }), errors: () => invoke("app.errors"),
      },
      agents: {
        list: () => snapshot.agents, select: id => invoke("agent", id),
        create: (name, description) => invoke("agent.create", "", { name, description }),
        rename: (id, name) => invoke("agent.rename", id, { name }),
        remove: id => invoke("agent.remove", id), restore: id => invoke("agent.restore", id),
        createBot: (id, budget) => invoke("agent.bot", id, { budget }),
      },
      sessions: {
        list: () => snapshot.sessions, select: id => invoke("session", id),
        browse: (owner, query = "") => invoke("sessions.browse", owner, { query }),
        directory: () => snapshot.directory, more: () => invoke("sessions.more", snapshot.directory?.owner),
        previous: () => invoke("sessions.previous", snapshot.directory?.owner),
        release: () => send({ type: "release", domain: "sessions" }),
        open: (owner, id) => invoke("sessions.open", id, { owner }),
        create: owner => owner ? invoke("sessions.create", owner) : invoke("new"),
        pin: (owner, id, pinned) => invoke("sessions.pin", id, { owner, pinned }),
        rename: (owner, id, name) => invoke("sessions.rename", id, { owner, name }),
        remove: (owner, id) => invoke("sessions.remove", id, { owner }),
        collapse: (owner, id) => invoke("sessions.collapse", id, { owner }),
      },
      projects: {
        list: () => snapshot.projects, select: id => invoke("project", id),
        create: name => invoke("project.create", "", { name }),
        fromFolder: () => invoke("project.folder", ""),
        rename: (id, name) => invoke("project.rename", id, { name }),
        remove: id => invoke("project.remove", id),
      },
      panels: { list: () => snapshot.panels, select: id => invoke("panel.select", id), close: id => invoke("panel.close", id) },
      previews: {
        list: () => snapshot.previews, select: id => invoke("preview.select", id), close: id => invoke("preview.close", id),
        move: (id, placement) => invoke("preview.move", id, { placement }), retry: id => invoke("preview.retry", id),
      },
      chat: {
        status: () => snapshot.chat, action: action => invoke("chat.action", action),
        branch: (id, summarize) => invoke("chat.branch", id, { summarize }),
        thinking: level => invoke("chat.thinking", level),
      },
      processes: {
        state: () => snapshot.processes,
        open: presentation => invoke("processes.open", "", { presentation }),
        close: () => invoke("processes.close"),
        toggle: id => invoke("processes.toggle", id),
        stop: id => invoke("processes.stop", id),
        next: () => invoke("processes.next"),
        first: () => invoke("processes.first"),
      },
      capabilities: {
        browse: () => invoke("capabilities.browse"), directory: () => snapshot.capabilities,
        toggle: id => invoke("capabilities.toggle", id),
        release: () => send({ type:"release", domain:"capabilities" }),
      },
      system: {
        status: () => snapshot.system, refresh: () => invoke("system.refresh"),
        approvals: () => invoke("system.approvals"), homeScreen: () => invoke("system.homeScreen"),
      },
      models: {
        list: () => snapshot.models, select: id => invoke("model", id),
        tools: () => snapshot.toolModels, manage: kind => invoke("model.manage", kind),
      },
      settings: {
        pages: () => snapshot.settingsNavigation.pages, status: () => snapshot.settingsNavigation,
        open: page => invoke("settings", page ?? "account"), close: () => invoke("close", "settings"),
      },
      directory: {
        state: () => snapshot.directoryControls,
        append: () => invoke("sessions.append"),
        menu: section => invoke("directory.menu", section),
        dismiss: () => send({type:"release", domain:"directory-menu"}),
        selectAgent: id => invoke("directory.agent", id),
        editSession: (id, action) => invoke("directory.session.edit", id, { action }),
        pinSession: (id, pinned) => invoke("directory.session.pin", id, { pinned }),
        collapseSession: id => invoke("directory.session.collapse", id),
      },
      state: { get: key => snapshot.state[key], set: (key, value) => send({ type: "state", key, value }) },
      ready() { layout(); send({ type: "ready" }); },
    };
    Object.defineProperty(window, "pinory", { value: Object.freeze(api) });
    function apply() {
      document.documentElement.lang = snapshot.language;
      document.documentElement.dataset.theme = snapshot.theme;
      document.documentElement.style.colorScheme = snapshot.mode;
      for (const [key, value] of Object.entries(snapshot.colors))
        document.documentElement.style.setProperty(`--${key}`, value);
    }
    port.onmessage = ({ data }) => {
      if (data.type === "viewport") { fitViewport(data.inset); layout(); return; }
      if (data.type === "snapshot") {
        snapshot = { ...snapshot, ...data.changes };
        if (["theme", "colors", "mode", "language"].some(key => Object.hasOwn(data.changes, key))) apply();
        data.snapshot = snapshot;
      }
      if (data.type === "image") {
        if (!data.blob) requested.delete(data.key);
        image(data.key, data.blob);
      }
      for (const callback of listeners) callback(snapshot, data);
      layout();
    };
    const fault = () => send({ type: "fault" });
    addEventListener("error", fault);
    addEventListener("unhandledrejection", fault);
    addEventListener("resize", layout);
    addEventListener("scroll", layout, true);
    fitViewport(inset);
    apply();
    const css = document.createElement("style");
    css.textContent = event.data.css;
    document.head.append(css);
    const template = document.createElement("template");
    template.innerHTML = event.data.html;
    for (const element of template.content.querySelectorAll("script,base,meta,link,frame,iframe,object,embed")) element.remove();
    document.body.replaceChildren(template.content);
    trace.observe(document.body, { attributes: true, subtree: true, childList: true });
    const program = document.createElement("script");
    program.nonce = event.data.nonce;
    program.type = "module";
    program.textContent = event.data.script;
    program.onerror = fault;
    document.head.append(program);
    program.remove();
  }
  window.addEventListener("message", start);
})();
