import { useLayoutEffect, useRef, useState } from "react";
import { observeLayout } from "../app/observe-layout";
import "./composer-tool-strip.css";

export type ComposerToolStripProps = {
  isStreaming: boolean;
  isCompacting: boolean;
  compressOldToolResults: boolean;
  contextPruningTooltip: string;
  gitReviewChangeCount: number;
  gitReviewAdditions: number;
  gitReviewDeletions: number;
  modelLabel: string;
  thinkingLabel: string;
  capabilityLabel: string;
  onSteer: () => void;
  onFollowUp: () => void;
  onOpenImage: () => void;
  onOpenFile: () => void;
  onSelectCapability: (anchor: HTMLButtonElement) => void;
  onToggleModel: (anchor: HTMLButtonElement) => void;
  onToggleThinking: (anchor: HTMLButtonElement) => void;
  onToggleCapabilityQuick: (anchor: HTMLButtonElement) => void;
  onToggleContextPruning: () => void;
  onOpenReview: () => void;
  onCompact: () => void;
};

export function ComposerToolStrip(props: ComposerToolStripProps) {
  const strip = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useLayoutEffect(() => {
    const syncScroll = () => {
      const element = viewport.current;
      if (!element) return;
      setCanScrollLeft(element.scrollLeft > 1);
      setCanScrollRight(element.scrollWidth - element.clientWidth - element.scrollLeft > 1);
    };
    const syncLayout = () => {
      if (!strip.current || !content.current) return;
      setOverflowing(content.current.scrollWidth > strip.current.clientWidth + 1);
      syncScroll();
    };
    const element = viewport.current;
    if (!element || !strip.current || !content.current) return;
    const stopLayout = observeLayout([strip.current, element, content.current], syncLayout);
    element.addEventListener("scroll", syncScroll, { passive: true });
    syncLayout();
    return () => {
      stopLayout();
      element.removeEventListener("scroll", syncScroll);
    };
  }, []);

  const scroll = (direction: -1 | 1) => {
    const element = viewport.current;
    if (!element) return;
    element.scrollBy({
      left: direction * Math.max(100, element.clientWidth * 0.75),
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  };

  return <div ref={strip} className="horizontal-tool-strip" role="group" aria-label="消息选项">
    {overflowing && canScrollLeft && <button className="tool-strip-arrow" type="button" aria-label="向左滚动工具栏" title="向左滚动" disabled={!canScrollLeft} onClick={() => scroll(-1)}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m8 4-4 4 4 4m5-8-4 4 4 4" /></svg>
    </button>}
    <div ref={viewport} className="tool-strip-viewport">
      <div ref={content} className="tool-strip-content">
        {props.isStreaming && <button className="composer-tool-button" type="button" title="引导当前生成" onClick={props.onSteer}>引导</button>}
        {props.isStreaming && <button className="composer-tool-button" type="button" title="排队到当前生成之后" onClick={props.onFollowUp}>跟进</button>}
        <button className="composer-icon-button" type="button" title="添加图片" onClick={props.onOpenImage}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><path d="m21 15-5-5L5 21"></path></svg>
        </button>
        <button className="composer-icon-button" type="button" title="添加文件" onClick={props.onOpenFile}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><path d="M14 2v6h6"></path></svg>
        </button>
        <button className="composer-tool-button composer-capability-button" type="button" title="选择 Skill 或能力" onClick={event => props.onSelectCapability(event.currentTarget)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4z"></path><path d="M8 9h8M8 13h5"></path></svg>
          <span>{props.capabilityLabel}</span>
        </button>
        <button className="composer-model-chip" type="button" title="切换模型" onClick={event => props.onToggleModel(event.currentTarget)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"></rect><rect x="9" y="9" width="6" height="6"></rect><path d="M9 1v3M15 1v3M9 20v3M15 20v3"></path></svg>
          <span>{props.modelLabel}</span>
        </button>
        <button className="composer-tool-button" type="button" title="切换思考等级" onClick={event => props.onToggleThinking(event.currentTarget)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 2A5.5 5.5 0 0 0 4 7.5c0 1.7.78 3.21 2 4.21V14a1 1 0 0 0 1 1h5a1 1 0 0 0 1-1v-2.29c1.22-1 2-2.51 2-4.21A5.5 5.5 0 0 0 9.5 2z"></path><path d="M7 18h5M8 21h3"></path></svg>
          <span>{props.thinkingLabel}</span>
        </button>
        <button className="composer-tool-button" type="button" title="功能模型" onClick={event => props.onToggleCapabilityQuick(event.currentTarget)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h5M15 7h5M4 17h9M19 17h1"></path><circle cx="12" cy="7" r="2"></circle><circle cx="16" cy="17" r="2"></circle></svg>
          <span>功能模型</span>
        </button>
        <button className={`composer-tool-button context-pruning-button${props.compressOldToolResults ? " enabled" : ""}`} type="button" title={props.contextPruningTooltip} aria-label="压缩旧结果" aria-pressed={props.compressOldToolResults} onClick={props.onToggleContextPruning}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4l5 5M4 9h5V4m11 0-5 5m0-5v5h5M4 20l5-5m-5 0h5v5m11 0-5-5m0 5v-5h5"></path></svg>
          <span>压缩旧结果</span>
        </button>
        {props.gitReviewChangeCount > 0 && <button className="composer-review-chip" type="button" title="查看工作区改动" onClick={props.onOpenReview}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2"></circle><circle cx="6" cy="19" r="2"></circle><circle cx="18" cy="12" r="2"></circle><path d="M6 7v10M8 5h3a7 7 0 0 1 7 7"></path></svg>
          <span>{props.gitReviewChangeCount} 个改动</span><em>+{props.gitReviewAdditions} -{props.gitReviewDeletions}</em>
        </button>}
        <button className={`composer-tool-button compact-button${props.isCompacting ? " compacting" : ""}`} type="button" title={props.isCompacting ? "停止总结" : "总结上下文"} disabled={props.isStreaming && !props.isCompacting} onClick={props.onCompact}>
          {props.isCompacting
            ? <svg viewBox="0 0 10 10" aria-hidden="true"><rect x="2" y="2" width="6" height="6" rx="1"></rect></svg>
            : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M10 14l-7 7M21 3l-7 7"></path></svg>}
          <span>{props.isCompacting ? "总结中..." : "总结"}</span>
        </button>
      </div>
    </div>
    {overflowing && canScrollRight && <button className="tool-strip-arrow" type="button" aria-label="向右滚动工具栏" title="向右滚动" disabled={!canScrollRight} onClick={() => scroll(1)}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 4 4 4-4 4m5-8 4 4-4 4" /></svg>
    </button>}
  </div>;
}
