import { contentViews, isConversationPart, settingsContentView } from "./workspace-theme-surfaces";

type Box = { x: number; y: number; right: number; bottom: number };
type Placement = Box & { id: string; layer: number };

function subtract(area: Box, cover: Box): Box[] {
  const x = Math.max(area.x, cover.x), y = Math.max(area.y, cover.y);
  const right = Math.min(area.right, cover.right), bottom = Math.min(area.bottom, cover.bottom);
  if (x >= right || y >= bottom) return [area];
  return [
    { ...area, bottom: y }, { ...area, y: bottom },
    { x: area.x, y, right: x, bottom }, { x: right, y, right: area.right, bottom },
  ].filter(box => box.right > box.x && box.bottom > box.y);
}

/** Position trusted surfaces above the page. Never adopt nodes from the guest. */
export class ThemeCompositor {
  private readonly mounted = new Map<HTMLElement, string>();
  private boxes: Placement[] = [];
  private exclusive?: string;
  private allowSettingsContent = false;
  private frame?: number;
  private readonly stage: HTMLElement;

  private readonly visible: (ids:ReadonlySet<string>)=>void;
  private afterLayout?: () => void;
  private last = "";
  constructor(stage: HTMLElement, visible:(ids:ReadonlySet<string>)=>void) { this.stage = stage; this.visible=visible; }

  presentExclusive(id?: string, allowSettingsContent = false) {
    if (this.exclusive === id && this.allowSettingsContent === allowSettingsContent) return;
    this.exclusive = id;
    this.allowSettingsContent = allowSettingsContent;
    this.refresh();
  }

  get exclusiveSurface() {
    const { exclusive, allowSettingsContent, boxes, stage } = this;
    return exclusive === "settings" && allowSettingsContent && boxes.some(box =>
      box.id === settingsContentView && box.x >= 0 && box.y >= 0 &&
      box.right <= stage.clientWidth && box.bottom <= stage.clientHeight &&
      box.right - box.x >= 200 && box.bottom - box.y >= 160 &&
      !boxes.some(cover => !cover.id && cover.layer > box.layer && cover.x < box.right && cover.right > box.x &&
        cover.y < box.bottom && cover.bottom > box.y)) ? undefined : exclusive;
  }

  private placements(viewport: Box): Placement[] {
    const id = this.exclusiveSurface;
    if (!id) return this.boxes;
    const panel = { ...viewport, id, layer: 0 };
    if (id !== "conversation" && id !== "inspector") return [panel];
    // During immersive mode only the width of a requested drawer comes from
    // the theme. The host keeps the app, dismissal target and panel in order.
    const drawer = this.boxes.find(box => box.id === id || contentViews.get(box.id) === id);
    if (!drawer || !this.boxes.some(box => box.id === "inspector-backdrop")) return [panel];
    const width = drawer.right - drawer.x;
    if (width < 260 || width > viewport.right) return [panel];
    return [
      { ...viewport, id: "applications", layer: 0 },
      { ...viewport, id: "inspector-backdrop", layer: 1 },
      { ...panel, x: viewport.right - width, layer: 2 },
    ];
  }

  arrange(raw: unknown, afterLayout?: () => void) {
    if (!Array.isArray(raw) || raw.length > 96) throw new Error("Invalid layout");
    const seen = new Set<string>();
    this.boxes = raw.map(row => {
      if (!Array.isArray(row) || row.length !== 6) throw new Error("Invalid surface");
      const [id, x, y, width, height, layer] = row;
      if (typeof id !== "string" || id.length > 300 || (id && seen.has(id)) ||
          ![x,y,width,height,layer].every(value => Number.isFinite(value) && Math.abs(value) <= 32768) ||
          width <= 0 || height <= 0) throw new Error("Invalid geometry");
      seen.add(id);
      return { id, x, y, right: x + width, bottom: y + height, layer };
    }).sort((a,b) => a.layer - b.layer);
    this.afterLayout = afterLayout;
    this.refresh();
  }

  refresh() {
    this.frame ??= requestAnimationFrame(() => {
      this.frame = undefined;
      const active = new Set<HTMLElement>();
      const slots = new Map(Array.from(this.stage.querySelectorAll<HTMLElement>(":scope > [data-surface], [data-app-surface], [data-app-controls], [data-conversation-part]"),
        node => [node.dataset.appControls ?? node.dataset.appSurface ?? node.dataset.surface ?? node.dataset.conversationPart!, node]));
      for (const [alias, group] of contentViews) {
        const node = slots.get(group);
        if (node) slots.set(alias, node);
      }
      const viewport = { x: 0, y: 0, right: this.stage.clientWidth, bottom: this.stage.clientHeight };
      const boxes = this.placements(viewport);
      const separate = boxes.some(box => box.id.startsWith("app:") && slots.has(box.id));
      const splitConversation = !boxes.some(box => box.id === "conversation" || contentViews.get(box.id) === "conversation")
        && boxes.some(box => isConversationPart(box.id));
      this.stage.toggleAttribute("data-separate-apps", separate);
      this.stage.toggleAttribute("data-split-conversation", splitConversation);
      const ids: string[] = [];
      for (const [i, box] of boxes.entries()) {
        const node = slots.get(box.id);
        if (!node || active.has(node) || (separate && node.dataset.surface === "applications") || (!splitConversation && isConversationPart(box.id))) continue;
        const { x, y, right, bottom } = box;
        let areas: Box[] = [{ x: Math.max(0, x), y: Math.max(0, y),
          right: Math.min(viewport.right, right), bottom: Math.min(viewport.bottom, bottom) }];
        if (areas[0]!.x >= areas[0]!.right || areas[0]!.y >= areas[0]!.bottom) continue;
        for (const cover of boxes) if (!cover.id && cover.layer > box.layer) {
          areas = areas.flatMap(area => subtract(area, cover));
          if (areas.length > 128) { areas = []; break; }
        }
        if (!areas.length) continue;
        active.add(node);
        ids.push(box.id);
        const clip = areas.length === 1 && areas[0]!.x === x && areas[0]!.y === y &&
          areas[0]!.right === right && areas[0]!.bottom === bottom ? "none"
          : `path("${areas.map(a => `M${a.x-x} ${a.y-y}H${a.right-x}V${a.bottom-y}H${a.x-x}Z`).join("")}")`;
        const style = `${box.id}:${x}:${y}:${right}:${bottom}:${i}:${clip}`;
        if (this.mounted.get(node) === style) continue;
        this.mounted.set(node, style);
        node.toggleAttribute("data-placed", true);
        node.dataset.placedView = box.id;
        for (const [key, value] of Object.entries({ x: `${x}px`, y: `${y}px`, w: `${right-x}px`, h: `${bottom-y}px`, z: String(i+1), clip }))
          node.style.setProperty(`--slot-${key}`, value);
      }
      for (const node of this.mounted.keys()) if (!active.has(node)) this.release(node);
      const key=JSON.stringify(ids.sort());
      if(key!==this.last){ this.last=key; this.visible(new Set(ids)); }
      const afterLayout = this.afterLayout;
      this.afterLayout = undefined;
      afterLayout?.();
    });
  }

  private release(node: HTMLElement) {
    node.removeAttribute("data-placed");
    delete node.dataset.placedView;
    for (const key of ["x","y","w","h","z","clip"]) node.style.removeProperty(`--slot-${key}`);
    this.mounted.delete(node);
  }

  dispose() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.afterLayout = undefined;
    this.stage.removeAttribute("data-separate-apps");
    this.stage.removeAttribute("data-split-conversation");
    for (const node of this.mounted.keys()) this.release(node);
  }
}

