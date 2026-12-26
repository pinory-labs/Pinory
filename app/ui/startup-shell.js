function startShell(catalogs) {
  const params = new URLSearchParams(location.search);
  const cacheKey = "pinory.startup-copy.v1";
  let projectId, cache;
  try {
    projectId = params.get("projectId") || localStorage.getItem("pinory.activeProjectId");
    cache = JSON.parse(localStorage.getItem(cacheKey) || "null");
  } catch { /* Storage is optional; the entry can still open. */ }
  const matches = value => value && value.until > Date.now() && typeof value.locale === "string" && value.messages;
  const saved = cache?.project?.id === projectId && matches(cache?.project) ? cache.project : matches(cache?.global) ? cache.global : undefined;
  const browserLocale = navigator.languages.flatMap(tag => [tag, tag.split("-")[0]])
    .find(tag => Object.hasOwn(catalogs, tag)) || "en";
  const locale = saved?.locale || browserLocale;
  const messages = { ...catalogs.en, ...catalogs[locale], ...saved?.messages };
  window.pinoryStartupCopy = { locale, messages, catalogs, cacheKey };
  const status = document.querySelector("[data-boot-message]");
  if (status) {
    status.textContent = messages[status.dataset.bootMessage || "opening"];
    status.closest(".boot-screen")?.setAttribute("lang", locale);
    if (status.dataset.bootMessage === "openingSafeMode") document.title = messages.safeTitle;
  }
  const retry = document.querySelector("[data-boot-retry]");
  if (retry) retry.textContent = messages.retryStartup;
}
