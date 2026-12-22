// Start the request alongside the entry module. The retry screen must also
// work when the workspace bundle itself fails to download.
(() => {
  const projectId = new URL(location.href).searchParams.get("projectId")
    || (() => { try { return localStorage.getItem("pinory.activeProjectId"); } catch { return null; } })();
  const readPreference = id => fetch("/api/interface-preference" + (id ? `?projectId=${encodeURIComponent(id)}` : ""), {
    credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000),
  });
  window.pinoryLocalePreferenceBoot = readPreference(projectId)
    .then(async response => {
      // The selected project can have been deleted or access can have been revoked.
      if (projectId && response.status === 404) response = await readPreference(undefined);
      return response.ok ? response.json() : null;
    }).catch(() => null);
  window.pinoryLocaleBoot = window.pinoryLocalePreferenceBoot.then(state => {
    const preference = state?.preference;
    const tags = preference === "system" ? navigator.languages.slice(0, 8) : [preference || "en"];
    const url = "/api/interface-locales?" + new URLSearchParams(tags.map(tag => ["language", tag]));
    return fetch(url, { cache: "no-cache", signal: AbortSignal.timeout(8000) })
      .then(response => response.ok ? response.json() : null).catch(() => null);
  }).catch(() => null);
  window.pinoryLocaleBoot.then(data => {
    if (!data) return;
    const { catalogs, workspaceCatalogs, selected } = data;
    const text = key => {
      const parts = (selected || "en").split("-");
      while (parts.length) {
        const tag = parts.join("-");
        const value = workspaceCatalogs?.[tag]?.messages[key] ?? catalogs[tag]?.messages[key];
        if (typeof value === "string") return value;
        parts.pop();
      }
      return catalogs.en.messages[key];
    };
    const apply = () => {
      const message = document.querySelector("[data-boot-message]");
      if (!message) return;
      message.textContent = text(message.dataset.bootMessage || "opening");
      const retry = document.querySelector("[data-boot-retry]");
      if (retry) retry.textContent = text("retryStartup");
      if (message.dataset.bootMessage === "openingSafeMode") document.title = text("safeTitle");
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply, { once: true });
    else apply();
  });
})();
