type HistoryAdapter = Pick<History, "state" | "pushState" | "replaceState">;

// Settings share the workspace document with Apps. Explicit close replaces the
// marker instead of traversing history, preserving sandboxed srcdoc frames in WebKit.
export function createSettingsPageNavigation(options: {
  history: HistoryAdapter;
  isOpen: () => boolean;
  requestClose: () => Promise<void>;
}) {
  const stateKey = "__pinorySettingsPage";
  const state = (): Record<string, unknown> => options.history.state && typeof options.history.state === "object" ? { ...options.history.state } : {};
  const url = () => typeof location === "undefined" ? "" : location.href;
  let active = false;
  let pending = false;
  let currentPage = "settings";

  function close() {
    active = false;
    try {
      const next = state();
      if (!(stateKey in next)) return;
      delete next[stateKey];
      options.history.replaceState(next, "", url());
    } catch { /* The visible return and close buttons work without History API support. */ }
  }
  close(); // A reload starts at the workspace, even if history retained a settings marker.

  function open(page: string) {
    currentPage = page;
    try {
      const next = { ...state(), [stateKey]: page };
      if (active) options.history.replaceState(next, "", url());
      else options.history.pushState(next, "", url());
      active = true;
    } catch { /* Embedded webviews may block History API changes. */ }
  }

  function handlePopState() {
    if (!options.isOpen()) return false;
    active = false;
    // Keep a back entry while the user reads an unsaved-changes prompt. A
    // second Android back gesture must stay inside Pinory as well.
    open(currentPage);
    if (pending) return true;
    pending = true;
    void options.requestClose().finally(() => {
      pending = false;
      if (!options.isOpen()) close();
    });
    return true;
  }

  return { open, close, handlePopState };
}
