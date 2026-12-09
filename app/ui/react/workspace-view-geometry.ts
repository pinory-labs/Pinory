import { observeLayout } from "../app/observe-layout";
export type ViewRect = { x: number; y: number; width: number; height: number };

/** Measure only the regions composed by this theme, in its own layout scope. */
export function observeThemeRegions(viewport: HTMLElement, report: (rects: readonly ViewRect[]) => void) {
  const owner = viewport.closest<HTMLElement>("[data-theme-layout-reserve]");
  const scope = owner?.closest<HTMLElement>("[data-theme-layout-scope]");
  if (!owner || !scope) return;
  let stop = () => {};
  const changes = new MutationObserver(() => bind());
  const bind = () => {
    stop();
    changes.disconnect();
    changes.observe(owner, { attributes: true, attributeFilter: ["data-theme-layout-reserve"] });
    const names = new Set(owner.dataset.themeLayoutReserve?.split(" ").filter(Boolean));
    if (!names.size) { report([]); return; }
    changes.observe(scope, { childList: true });
    for (const layer of scope.querySelectorAll(":scope > [data-theme-layout-layer]"))
      changes.observe(layer, { childList: true, attributes: true, attributeFilter: ["hidden"] });
    const regions = Array.from(scope.querySelectorAll<HTMLElement>(
      ":scope > [data-theme-layout-region], :scope > [data-theme-layout-layer] > [data-theme-layout-region]",
    )).filter(element => names.has(element.dataset.themeLayoutRegion!));
    const measure = () => {
      const { left, top } = viewport.getBoundingClientRect();
      report(regions.flatMap(element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return width && height ? [{ x: x - left, y: y - top, width, height }] : [];
      }));
    };
    stop = observeLayout([scope, viewport, ...regions], measure);
    measure();
  };
  bind();
  return () => { changes.disconnect(); stop(); };
}
