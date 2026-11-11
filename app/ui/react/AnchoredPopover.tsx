import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

export type AnchoredPopoverProps = {
  anchor: HTMLElement | null;
  mobile: boolean;
  dark: boolean;
  label: string;
  width: number;
  onClose: () => void;
  children: React.ReactNode;
};

type PopoverPosition = CSSProperties & { visibility: "hidden" | "visible" };

export function AnchoredPopover(props: AnchoredPopoverProps) {
  const panel = useRef<HTMLDivElement>(null);
  const latestProps = useRef(props);
  const [position, setPosition] = useState<PopoverPosition>({ visibility: "hidden" });
  latestProps.current = props;

  useEffect(() => {
    let frame = 0;
    const updatePosition = () => {
      const { anchor, mobile, width, onClose } = latestProps.current;
      if (!anchor?.isConnected) {
        onClose();
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const gutter = 12;
      const gap = 8;
      const panelWidth = Math.min(mobile ? window.innerWidth - gutter * 2 : width, window.innerWidth - gutter * 2);
      const above = rect.top - gutter - gap;
      const below = window.innerHeight - rect.bottom - gutter - gap;
      const placeAbove = above >= 220 || above >= below;
      setPosition({
        width: `${panelWidth}px`,
        left: `${mobile ? gutter : Math.max(gutter, Math.min(rect.left, window.innerWidth - panelWidth - gutter))}px`,
        top: placeAbove ? "auto" : `${rect.bottom + gap}px`,
        bottom: placeAbove ? `${window.innerHeight - rect.top + gap}px` : "auto",
        maxHeight: `${Math.max(0, Math.min(430, placeAbove ? above : below))}px`,
        visibility: "visible",
      });
    };
    const schedulePosition = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        updatePosition();
      });
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      const { anchor, onClose } = latestProps.current;
      if (target instanceof Node && !panel.current?.contains(target) && !anchor?.contains(target)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      latestProps.current.anchor?.focus({ preventScroll: true });
      latestProps.current.onClose();
    };
    updatePosition();
    window.addEventListener("resize", schedulePosition);
    window.addEventListener("scroll", schedulePosition, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedulePosition);
      window.removeEventListener("scroll", schedulePosition, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [props.anchor, props.mobile, props.width]);

  return createPortal(<div className={`composer-popover-layer${props.dark ? " dark" : ""}${props.mobile ? " mobile" : ""}`}>
    <div ref={panel} className="composer-popover composer-detached-popover" style={position} role="dialog" aria-label={props.label}>
      {props.children}
    </div>
  </div>, document.body);
}
