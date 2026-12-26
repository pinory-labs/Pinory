import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { captureConversationAnchor, listenForConversationTopIntent, reachedConversationTop } from "../app/conversation-scroll";
import { ArrowLeft, Bot, PanelLeft, Settings2, UserRoundPlus } from "lucide-react";
import { defaultBotTaskMaximum, maxBotFileCount, maxBotInputBytes, type BotAllowance, type BotCard, type BotDeliveryFiles, type BotProfilePatch, type BotPushMessage, type BotRunView } from "../../shared/bots.ts";
import type { BotHostingStatus } from "../../shared/agents.ts";
import { projectImageMimeType } from "../../shared/session-image-reference.ts";
import { BotSettingsDialog, type BotSettingsSection } from "./BotSettingsDialog.tsx";
import type { AgentSettingsTarget } from "../app/agent-workspace-controller.ts";
import { BotRequestAlert } from "./BotRequestAlert.tsx";
import { ComposerDraftInput } from "./ComposerDraftInput.tsx";
import { ComposerAttachmentButtons } from "./ComposerToolStrip.tsx";
import { VoiceControls } from "./VoiceControls.tsx";
import type { VoiceCapabilityKind } from "../app/voice-controller.ts";
import { formatEventTime } from "../app/workspace-message-format.ts";
import { useBotConversation } from "./useBotConversation.ts";
import { hasDraggedFiles, openAttachmentPicker } from "../app/workspace-attachments.ts";
import { BotOutputActions } from "./BotOutputActions.tsx";
import { CopyMessage, DeliveredMessageText } from "./MessageContent";
import { useBotScheduledMessages } from "./useBotScheduledMessages.ts";
import { botApi, botApiUrl, botTargetPath } from "../app/bot-client.ts";
import { WorkspaceComposerLayout } from "./WorkspaceComposerLayout";
import { useInterfaceLanguage } from "../app/interface-language";
import { useUiText } from "../app/interface-messages";
import "./private-bots.css";

function MessageTime({ value }: { value: number }) {
  const locale = useInterfaceLanguage();
  const date = new Date(value);
  return <time dateTime={date.toISOString()} title={date.toLocaleString(locale)}>{formatEventTime(value, locale)}</time>;
}

function BotWorkNotice({ expiresAt, href }: { expiresAt: number; href: string }) {
  const locale = useInterfaceLanguage(), text = useUiText();
  const date = new Date(expiresAt);
  return <p className="bot-work-notice">
    {text("botWorkRetention")}{" "}<time dateTime={date.toISOString()}>{date.toLocaleString(locale)}</time>
    {" · "}<a href={href} download>{text("exportWork")}</a>
  </p>;
}

function BotRenewal({ projectId, target }: { projectId: string; target: string }) {
  const text = useUiText();
  const [shops, setShops] = useState<{ name: string; url: string }[]>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);
  const load = async () => {
    if (request.current) return;
    const current = request.current = new AbortController();
    setLoading(true);
    setError(false);
    try {
      const { items } = await botApi<{ items: { name: string; url: string }[] }>(
        projectId, `${target}/renewal-markets`, "GET", undefined, current.signal);
      if (!current.signal.aborted) setShops(items);
    } catch {
      if (!current.signal.aborted) setError(true);
    } finally {
      request.current = null;
      if (!current.signal.aborted) setLoading(false);
    }
  };
  return <div className="bot-work-notice">
    {shops === undefined && <button type="button" onClick={() => void load()} disabled={loading}>
      {text(loading ? "botRenewalLoading" : "botRenewal")}</button>}
    {shops?.map(shop => <a key={shop.url} href={shop.url} target="_blank" rel="noreferrer">{text("viewPlansIn", shop)}</a>)}
    {shops?.length === 0 && <span role="status">{text("botNoMarket")}</span>}
    {error && <span role="status">{text("botRenewalFailed")}</span>}
  </div>;
}

export type BotComposerHandle = { append: (text: string) => void };

function ScheduledAttachments({ projectId, target, message }: { projectId: string; target: string; message: BotPushMessage }) {
  const text = useUiText();
  const route = `${target}/delivery/${message.id}`;
  const query = { conversationId: message.conversationId };
  const [result, setResult] = useState<BotDeliveryFiles>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function load() {
    if (pending.current) return;
    const controller = pending.current = new AbortController();
    setLoading(true);
    setError("");
    try {
      const data = await botApi<NonNullable<typeof result>>(projectId, route, "GET", undefined, controller.signal, query);
      if (!controller.signal.aborted) setResult(data);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : text("readAttachmentsFailed"));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  return result ? <BotOutputActions projectId={projectId} expiresAt={result.expiresAt}
    files={result.files.map(file => ({ name: file.name, savedPath: file.savedPath,
      href: botApiUrl(projectId, `${route}/files/${file.index}`, query) }))} />
    : <div className="bot-work-notice">
      <button type="button" disabled={loading} onClick={() => void load()}>{text(loading ? "readAttachments" : error ? "retryAttachments" : "showAttachments")}</button>
      {error && <small role="status">{error}</small>}
    </div>;
}

const timeline = (runs: BotRunView[], pushes: BotPushMessage[]) => {
  const messages = [
    ...runs.flatMap(run => [
      ...(run.message ? [{ id: `user:${run.id}`, at: run.createdAt, type: "user" as const, run }] : []),
      { id: `reply:${run.id}`, at: run.finishedAt ?? run.createdAt, type: "reply" as const, run },
    ]),
    ...pushes.map(push => ({ id: `push:${push.id}`, at: Date.parse(push.publishedAt), type: "push" as const, push })),
  ];
  return messages.sort((a, b) => a.at - b.at);
};

type BotConversationProps = {
  ref?: Ref<BotComposerHandle>; projectId: string; userId?: string; bot: BotCard; close: () => void; onAccept: () => void; hosted?: boolean; visible: boolean; drawer: boolean;
  hostingStatus?: BotHostingStatus;
  conversationId?: string; focusDraft?: boolean; onSent: () => void; onSaveProfile: (patch: BotProfilePatch) => Promise<BotCard>;
  refreshBot: () => void;
  editSource?: (target: AgentSettingsTarget) => void;
  sidebarTitle: string; toggleSidebar?: () => void; appTabs?: ReactNode;
  mobile: boolean; speechInputAvailable: boolean; configureVoice: (kind: VoiceCapabilityKind) => void;
};

/** Bot settings belong to the Bot; only the message surface switches per conversation. */
export function BotConversation(props: BotConversationProps) {
  const text = useUiText();
  if (props.bot.sourceDetached) return <section className="bot-work-notice" data-conversation-part="conversation-tools" role="status">
    <strong>{props.bot.name} · {text("botRetiredLabel")}</strong>
    <p>{text("botDetachedHint")}</p>
    <button type="button" onClick={props.close}>{text("close")}</button>
  </section>;
  return <ConnectedBotConversation {...props}/>;
}

function ConnectedBotConversation(props: BotConversationProps) {
  const { bot, projectId, conversationId, hosted, hostingStatus, editSource, refreshBot, onSaveProfile } = props;
  const [settings, setSettings] = useState<BotSettingsSection>();
  const [maximum, setMaximum] = useState("");
  const [allowance, setAllowance] = useState<BotAllowance>();
  const [allowanceRevision, reloadAllowance] = useState(0);
  const needsAllowance = bot.kind === "external" && !bot.invitationPending && !bot.freeInvitation && bot.state === "live";
  const reviseAllowance = useCallback(() => reloadAllowance(revision => revision + 1), []);
  useEffect(() => {
    if (!needsAllowance) return;
    const request = new AbortController();
    void botApi<BotAllowance>(projectId, `${botTargetPath(bot)}/allowance`, "GET", undefined, request.signal)
      .then(value => { if (!request.signal.aborted) setAllowance(value); }).catch(() => {});
    return () => request.abort();
  }, [projectId, bot.id, needsAllowance, allowanceRevision]);
  useEffect(() => {
    if (!needsAllowance) return;
    const at = allowance?.resetAt ? Date.parse(allowance.resetAt) : undefined;
    const timer = at && at > Date.now() && setTimeout(reviseAllowance, Math.min(at - Date.now() + 500, 2 ** 31 - 1));
    window.addEventListener("focus", reviseAllowance);
    return () => { if (timer) clearTimeout(timer); window.removeEventListener("focus", reviseAllowance); };
  }, [allowance?.resetAt, needsAllowance, reviseAllowance]);
  const suggested = Math.min(defaultBotTaskMaximum, needsAllowance ? allowance?.maximum ?? Infinity : Infinity);
  const edit = editSource && bot.kind === "own" && bot.agentId ?
    (tab: AgentSettingsTarget["tab"]) => { setSettings(undefined); editSource({ id: bot.agentId!, tab }); } : undefined;
  return <>
    <BotChat key={JSON.stringify([projectId, props.userId, botTargetPath(bot), conversationId])} {...props} maximum={maximum} allowance={needsAllowance ? allowance : undefined}
      suggested={suggested} reviseAllowance={reviseAllowance} openSettings={setSettings} openSourceSettings={edit} />
    {settings && <BotSettingsDialog projectId={projectId} bot={bot} hosted={hosted} hostingStatus={hostingStatus}
      initialSection={settings} conversationId={bot.kind === "external" && !bot.invitationPending ? conversationId : undefined}
      close={() => setSettings(undefined)} save={onSaveProfile} refreshBot={refreshBot}
      usage={{ maximum, setMaximum, suggested }} editSource={edit} />}
  </>;
}

function BotChat({ ref, projectId, userId, bot, conversationId, focusDraft, close, onAccept, onSent, hosted, openSettings, openSourceSettings, maximum, refreshBot,
  allowance, suggested, reviseAllowance,
  visible, drawer, sidebarTitle, toggleSidebar, appTabs, mobile, speechInputAvailable, configureVoice }: BotConversationProps & {
  openSettings: (section: BotSettingsSection) => void; openSourceSettings?: (tab: AgentSettingsTarget["tab"]) => void; maximum: string;
  allowance?: BotAllowance; suggested: number; reviseAllowance: () => void;
}) {
  const locale = useInterfaceLanguage(), text = useUiText();
  const chat = useBotConversation(projectId, userId, bot, conversationId, onAccept, onSent, maximum, suggested);
  const lastSettlement = chat.runs.filter(run => run.finishedAt && !run.settling).at(-1)?.id;
  const seenSettlement = useRef(lastSettlement);
  useEffect(() => {
    if (seenSettlement.current && lastSettlement && seenSettlement.current !== lastSettlement || seenSettlement.current === undefined && lastSettlement) {
      if (bot.kind === "external" && !bot.freeInvitation) reviseAllowance();
    }
    seenSettlement.current = lastSettlement;
  }, [lastSettlement, bot.kind, bot.freeInvitation, reviseAllowance]);
  const externalConversation = chat.external && chat.accepted ? conversationId : undefined;
  const refreshScheduledTurn = useCallback(() => { chat.refreshConversation(); onSent(); }, [chat.refreshConversation, onSent]);
  const pushes = useBotScheduledMessages(projectId, chat.target, externalConversation, refreshScheduledTurn);
  const messages = timeline(chat.runs, pushes.items.filter(message => message.conversationId === conversationId));
  const draftInput = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const scroller = useRef<HTMLDivElement>(null), follow = useRef(true);
  const previousTop = useRef(0), paging = useRef(false);
  const restoreHistory = useRef<(() => void) | undefined>(undefined);
  const loadHistory = useCallback(async () => {
    const list = scroller.current;
    if (!list || paging.current || chat.loading || (!chat.loadEarlier && !pushes.loadEarlier)) return;
    paging.current = true;
    follow.current = false;
    // Each cursor can complete independently; preserve the anchor for both commits.
    restoreHistory.current = captureConversationAnchor(list);
    try { await Promise.all([chat.loadEarlier?.(), pushes.loadEarlier?.()]); }
    finally { paging.current = false; }
  }, [chat.loading, chat.loadEarlier, pushes.loadEarlier]);
  useEffect(() => {
    if (visible && scroller.current) return listenForConversationTopIntent(scroller.current, () => void loadHistory());
  }, [visible, loadHistory]);
  const loadingEarlier = chat.loadingEarlier || pushes.more;
  useLayoutEffect(() => {
    restoreHistory.current?.();
    if (!loadingEarlier && !paging.current) restoreHistory.current = undefined;
  });
  const [dragging, setDragging] = useState(false);
  const focusOnShow = useRef(false);
  useImperativeHandle(ref, () => ({ append: text => {
    chat.appendText(text);
    if (visible && draftInput.current) draftInput.current.focus();
    else focusOnShow.current = true;
  } }), [chat.appendText, visible]);
  useEffect(() => {
    const element = scroller.current;
    if (element && follow.current && visible) {
      element.scrollTop = element.scrollHeight;
      previousTop.current = element.scrollTop;
    }
  }, [messages.at(-1)?.id, chat.runs.at(-1)?.status, conversationId, visible]);
  useEffect(() => {
    if (visible && chat.accepted && (focusDraft || focusOnShow.current)) {
      draftInput.current?.focus();
      focusOnShow.current = false;
    }
  }, [chat.accepted, focusDraft, visible]);
  const resizeDraft = () => {
    const input = draftInput.current;
    if (!input) return;
    input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  };
  useEffect(resizeDraft, [chat.text]);
  const canAttach = Boolean(conversationId && !chat.sending && !chat.uploadingCount && !chat.pending && chat.remainingCount);
  const uploadFiles = (files: File[]) => {
    if (!canAttach || !files.length) return;
    void chat.uploadFiles(files).catch(failure => chat.setError(failure instanceof Error ? failure.message : text("attachmentUploadFailed")));
  };
  const canRecommend = hosted && !chat.external;
  const recommend = () => openSettings("invite");
  const settings = () => openSettings("profile");
  const botTypeLabel = text(chat.external ? "externalBot" : "ownBot");
  const toolbar = <header className="chat-topbar bot-chat-topbar">
      {!appTabs && toggleSidebar && <button type="button" className="topbar-icon-button chat-shell-navigation" title={sidebarTitle} aria-label={sidebarTitle}
        onClick={toggleSidebar}><PanelLeft size={16} /></button>}
      {toggleSidebar && <button type="button" className="topbar-icon-button" title={text("backToAgent")} aria-label={text("backToAgent")} onClick={close}><ArrowLeft size={16} /></button>}
      <div className="bot-chat-title"><Bot size={16} aria-hidden="true" /><strong>{bot.name}</strong><small>{botTypeLabel}</small></div>
      {canRecommend && <button type="button" className="topbar-icon-button bot-recommend-button"
        title={text("recommendBot")} aria-label={text("recommendBot")} onClick={recommend}>
        <UserRoundPlus size={16} aria-hidden="true" /><span>{text("recommend")}</span>
      </button>}
      <button type="button" className="topbar-icon-button" title={text("botSettings")} aria-label={text("botSettings")}
        onClick={settings}><Settings2 size={16} /></button>
    </header>;
  const history = <div className="message-list" data-conversation-part="conversation-history" ref={scroller} onScroll={event => {
      const list = event.currentTarget;
      const atTop = reachedConversationTop(list.scrollTop, previousTop.current);
      previousTop.current = list.scrollTop;
      follow.current = !atTop && list.scrollHeight - list.scrollTop - list.clientHeight < 80;
      if (atTop && visible) void loadHistory();
      else if (paging.current) restoreHistory.current = captureConversationAnchor(list);
    }}><div className="message-list-content">
      {(chat.loadEarlier || pushes.loadEarlier) && <div className="message-history-gate">
        <button type="button" disabled={loadingEarlier} onClick={() => void loadHistory()}>
          {text(loadingEarlier ? "reading" : "showEarlierMessages")}</button>
        {pushes.error && <small role="status">{pushes.error}</small>}
      </div>}
      {chat.accepted && chat.loading ? <p className="bot-chat-empty" role="status">{text("loadingConversation")}</p> : !messages.length && chat.accepted &&
        <p className="bot-chat-empty">{text("botChatEmpty", { name: bot.name })}</p>}
      {messages.map(message => {
        if (message.type === "push") return <article key={message.id} data-message-id={message.id} className="message assistant-message bot-push-message">
          <div className="assistant-content"><DeliveredMessageText text={message.push.text} />
            {message.push.hasFiles && <ScheduledAttachments projectId={projectId} target={chat.target} message={message.push} />}
          </div>
          <div className="assistant-footer"><span title={text("scheduleTime", { time: new Date(message.push.dueAt).toLocaleString(locale) })}>{text("botPush")}</span>
            <MessageTime value={message.at} />
            <CopyMessage text={message.push.text} />
            <button type="button" className="bot-push-reply" onClick={() => {
              chat.setQuote({ id: message.push.id, preview: message.push.text.trim().replace(/\s+/gu, " ").slice(0, 80) });
              draftInput.current?.focus();
            }}>{text("quoteReply")}</button>
          </div></article>;
        const { run } = message;
        if (message.type === "user") return <article key={message.id} data-message-id={message.id} className="message user-message"><div className="user-bubble"><div className="user-bubble-content">
          <p className="message-text">{run.message}</p>
          {run.attachments?.map((name, index) => <span key={index} className="message-attachment">{name}</span>)}
        </div></div><div className="message-actions user-actions">
          <CopyMessage text={run.message!} />
          {run.dueAt !== undefined && <span>{text("scheduledSend")} <MessageTime value={run.dueAt} /></span>}
          <MessageTime value={run.createdAt} /></div></article>;
        return <article key={message.id} data-message-id={message.id} className="message assistant-message"><div className="assistant-content">
          {run.status === "queued" || run.status === "running" ? <p className="message-text" role="status">{text(run.status === "queued" ? "queued" : "botReplying")}</p> : <>
            {run.text && <DeliveredMessageText text={run.text} />}
            {run.error && <p className="message-text" role="status">{run.error}</p>}
            {run.status === "cancelled" && <p className="message-text">{text("cancelled")}</p>}
            {!!run.files?.length && <BotOutputActions projectId={projectId} expiresAt={run.outputsExpireAt}
              files={run.files.map(file => ({ name: file.name, savedPath: file.savedPath, href: chat.download(run.id, file.index) }))} />}
          </>}
        </div>{run.finishedAt && <div className="assistant-footer">
          <MessageTime value={run.finishedAt} />
          {run.text && <CopyMessage text={run.text} />}
        </div>}</article>;
      })}
    </div></div>;
  const input = <div className="composer-body">
          {chat.quote && <div className="bot-work-notice">
            <span>{text("quotedBotPush", { text: chat.quote.preview })}</span>{" "}
            <button type="button" onClick={() => chat.setQuote(undefined)}>{text("removeQuote")}</button>
          </div>}
          <ComposerDraftInput label={text("message")} maxLength={40_000} value={chat.text}
            disabled={!conversationId}
            attachments={chat.files.map(({ path, name }) => ({ id: path, name, imageUrl: projectImageMimeType(name)
              ? `/api/attachments?${new URLSearchParams({ operation: "download", inline: "1", variant: "chat", projectId, path })}` : "" }))}
            selectedCapabilities={[]} isUploadingAttachments={chat.uploadingCount > 0} pendingAttachmentUploadCount={chat.uploadingCount}
            onValueChange={chat.setText} onInput={resizeDraft} onTextarea={node => { draftInput.current = node; }}
            onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={event => {
              if (mobile || event.key !== "Enter" || event.shiftKey || event.isComposing || composing.current || event.keyCode === 229) return;
              event.preventDefault(); follow.current = true; void chat.submit();
            }} onPaste={event => {
              if (!event.clipboardData?.files.length) return;
              event.preventDefault();
              uploadFiles(Array.from(event.clipboardData.files));
            }} onRemoveCapability={() => {}} onRemoveAttachment={chat.remove} />
        </div>;
  const submit = <div className="composer-submit-column">
          {visible && conversationId && <VoiceControls projectId={projectId} sessionId={conversationId} draftOnly
            speechInputAvailable={speechInputAvailable} speechOutputAvailable={false} canAutoSend={false}
            isStreaming={chat.sending || Boolean(chat.pending)} latestReplyId="" latestReplyText=""
            onConfigure={configureVoice} onTranscript={text => {
              chat.appendText(text); draftInput.current?.focus();
            }} />}
          {chat.pending ? <button type="button" className="stop-inline-button" disabled={chat.stopping} onClick={() => void chat.stop()}>{text(chat.pending.status === "queued" ? "cancelQueued" : "stop")}</button>
            : <button type="submit" className="send-button" disabled={chat.loading || chat.sending || chat.uploadingCount > 0 || (allowance?.maximum === 0 && !chat.retrying) || (!chat.text.trim() && !chat.files.length) || (chat.external && bot.state !== "live")}>
              {text(chat.sending ? "sending" : chat.retrying ? "retrySend" : "send")}</button>}
        </div>;
  const tools = <div className="composer-footer"><div className="tool-strip-content" role="group" aria-label={text("messageAttachments")}>
        <ComposerAttachmentButtons onOpenImage={() => openAttachmentPicker(fileInput.current, "image/*")}
          onOpenFile={() => openAttachmentPicker(fileInput.current)} disabled={!canAttach} />
        {chat.files.length > 0 && <small>{text("attachmentLimits", { count: chat.files.length, limit: maxBotFileCount, size: maxBotInputBytes / 1024 ** 2 })}</small>}
      </div></div>;
  const composer = <div className="composer-shell" data-conversation-part="conversation-composer">
      {chat.external && bot.state !== "live" && chat.accepted && <p className="bot-work-notice" role="status">
        {text(bot.unavailableReason === 'withdrawing' ? 'botWithdrawing' : bot.state === "retired" ? "botRetired" : bot.unavailableReason === "host-offline" ? "botOffline"
          : bot.unavailableReason === "author-paused" ? "botPaused" : bot.unavailableReason === "access-expired" ? "botAccessEnded" : "botCannotReceive")}
        {bot.state === "paused" && <button type="button" onClick={() => {
          refreshBot(); chat.refreshConversation(); reviseAllowance();
        }}>{text("tryAgain")}</button>}
      </p>}
      {bot.optionalInvitation && <p className="bot-work-notice">
        {text("optionalBotInvitation")} <button type="button" disabled={chat.sending} onClick={() => void chat.accept()}>{text("acceptBotInvitation")}</button>
      </p>}
      {allowance && <p className="bot-work-notice">
        {text(allowance.plan === "monthly" ? "botMonthly" : "botUsagePlan")} · {allowance.maximum > 0
          ? text("botTurnMax", { amount: allowance.maximum.toLocaleString(locale) }) : text("botNoAllowance")}
        {allowance.resetAt && <> · {text("resetsAt")} <MessageTime value={Date.parse(allowance.resetAt)} /></>}
      </p>}
      {chat.external && chat.accepted && !bot.freeInvitation && (bot.unavailableReason === "access-expired" ||
        allowance?.maximum === 0 && !allowance.resetAt) && <BotRenewal key={`${projectId}:${chat.target}`} projectId={projectId} target={chat.target} />}
      {chat.error && <BotRequestAlert className="bot-send-error" error={chat.error}
        openModel={openSourceSettings && (() => openSourceSettings("model"))} />}
      {!chat.loading && conversationId && chat.workExpiresAt !== undefined &&
        <BotWorkNotice expiresAt={chat.workExpiresAt} href={botApiUrl(projectId, `${chat.target}/conversations/${conversationId}`)} />}
      {chat.accepted ? <form className={`composer${dragging ? " drag-active" : ""}`} onSubmit={event => {
        event.preventDefault(); follow.current = true; void chat.submit();
      }} onDragOver={event => {
        if (!hasDraggedFiles(event.nativeEvent)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = canAttach ? "copy" : "none";
        if (canAttach) setDragging(true);
      }} onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }} onDrop={event => {
        if (!hasDraggedFiles(event.nativeEvent)) return;
        event.preventDefault(); setDragging(false); uploadFiles(Array.from(event.dataTransfer.files));
      }}>
        <input ref={fileInput} className="composer-file-input" type="file" multiple onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          uploadFiles(files);
        }} />
        {dragging && <div className="composer-drop-target" aria-hidden="true">
          <strong>{text("dropAttachment")}</strong><span>{text("attachmentDropHint")}</span>
        </div>}
        <WorkspaceComposerLayout input={input} submit={submit} tools={tools}/>
      </form> : <button type="button" className="send-button" disabled={chat.sending} onClick={() => void chat.accept()}>{text("acceptBotInvitation")}</button>}
    </div>;
  return <section aria-label={bot.name} data-chat-hidden={!visible || undefined} className={`chat-panel bot-chat${appTabs ? " with-app-tabs" : ""}${drawer ? " app-chat-drawer" : ""}`}
    style={{ display: visible ? undefined : "none" }}>
    <div data-conversation-part="conversation-tools">{appTabs}{toolbar}</div>
    {history}{composer}
  </section>;
}
