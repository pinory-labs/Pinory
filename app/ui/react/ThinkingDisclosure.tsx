import { useUiText } from "../app/interface-messages";
import { useEffect, useRef, useState } from "react";

type ThinkingDisclosureProps = {
  active: boolean;
  thoughts: readonly string[];
};

export function ThinkingDisclosure({ active, thoughts }: ThinkingDisclosureProps) {
  const text = useUiText();
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLPreElement>(null);
  const open = userOpen ?? active;
  const previewing = active && userOpen === null;
  const transcript = thoughts.join("\n\n");

  useEffect(() => {
    if (!previewing || !content.current) return;
    const observer = new ResizeObserver(() => {
      if (previewing && viewport.current) {
        viewport.current.scrollTop = viewport.current.scrollHeight;
      }
    });
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [previewing]);

  return <div className={`thinking-block${active ? " active" : ""}`}>
    <button type="button" aria-expanded={open} onClick={() => setUserOpen(!open)}>
      <strong>{active ? text("thinkingInProgress") : text("thinkingLabel")}</strong>
      <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg>
    </button>
    {open && <div ref={viewport} className={`thinking-content${previewing ? " previewing" : ""}`}>
      <pre ref={content}>{transcript}</pre>
    </div>}
  </div>;
}
