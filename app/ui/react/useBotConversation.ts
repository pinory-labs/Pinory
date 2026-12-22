import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { botRunProgress, defaultBotTaskMaximum, isBotAttachmentName, maxBotFileCount, maxBotInputBytes, type BotCard, type BotConversationPage, type BotProjectFile, type BotRunStatusResponse, type BotRunView } from "../../shared/bots.ts";
import { botApi, botApiUrl, botTargetPath } from "../app/bot-client.ts";
import { createClientId } from "../app/client-id.ts";
import { uploadPreparedAttachment } from "../app/attachment-upload.ts";
import { readAttachmentUploadError } from "../app/workspace-attachments.ts";
import { botDraft, botSubmission, updateBotDraft, watchBotDraft } from "../app/bot-composer-drafts.ts";
import { currentInterfaceText, useUiText } from "../app/interface-messages.ts";

type RunPage = BotConversationPage;
const totalBytes = (files: readonly { size: number }[]) => files.reduce((sum, file) => sum + file.size, 0);

/** All draft attachments reference the caller's project; the host takes the copy at send time. */
export function useBotConversation(projectId: string, userId: string | undefined, bot: BotCard, conversationId: string | undefined,
  onAccept: () => void, onSent: () => void, maximum: string, suggestedMaximum = defaultBotTaskMaximum) {
  const external = bot.kind === "external";
  const target = botTargetPath(bot);
  const path = `${target}/runs`;
  const [recent, setRecent] = useState<RunPage>({ runs: [] });
  const [older, setOlder] = useState<RunPage>();
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const scope = JSON.stringify([userId, projectId, target, conversationId]);
  const draft = useSyncExternalStore(useCallback(notify => watchBotDraft(scope, notify), [scope]),
    useCallback(() => botDraft(scope), [scope]));
  const { text, files, quote } = draft;
  const tr = useUiText();
  const { message, sameAttempt, attachmentOnly } = botSubmission(draft, maximum, tr("botAttachedFiles"));
  const setText = useCallback((text: string) => updateBotDraft(scope, draft => ({ ...draft, text })), [scope]);
  const setFiles = (edit: (files: BotProjectFile[]) => BotProjectFile[]) =>
    updateBotDraft(scope, draft => ({ ...draft, files: edit(draft.files) }));
  const appendText = useCallback((value: string) => updateBotDraft(scope, draft => ({
    ...draft, text: [draft.text.trimEnd(), value.trim()].filter(Boolean).join("\n").slice(0, 40_000),
  })), [scope]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [error, setError] = useState<string | Error>(""), [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState("");
  const [sending, setSending] = useState(false), [stopping, setStopping] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const refreshConversation = useCallback(() => setRefresh(value => value + 1), []);
  const accepted = !bot.invitationPending;
  const readGeneration = useRef(0), submitting = useRef(false);
  const upload = useRef<AbortController>(null);
  useEffect(() => () => upload.current?.abort(), []);
  const pending = recent.runs.find(run => run.status === "queued" || run.status === "running");
  const earlierCursor = older ? older.before : recent.before;

  useEffect(() => {
    if (!accepted || !conversationId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 1_500, queuePolls = 0, reading = false, refreshPending = false, known: RunPage | undefined;
    const read = async (full = false) => {
      if (controller.signal.aborted || document.hidden) return;
      if (reading) { refreshPending ||= full; return; }
      if (timer) clearTimeout(timer);
      reading = true;
      const generation = readGeneration.current;
      try {
        const active = known?.runs.filter(botRunProgress);
        let value: RunPage;
        let watching = full;
        if (!full && known && active?.length === 1) {
          const previous = active[0]!;
          const status = await botApi<BotRunStatusResponse>(projectId, `${path}/${previous.id}`, "GET", undefined, controller.signal,
            { after: botRunProgress(previous)! });
          const { run } = status;
          watching = status.watching === true;
          // An older host omits the workspace expiry on completion.
          if (!previous.finishedAt && run.finishedAt && status.workExpiresAt === undefined) {
            value = await botApi<RunPage>(projectId, path, "GET", undefined, controller.signal, { conversationId });
          } else value = { ...known, runs: known.runs.map(item => item.id === run.id ? run : item),
            ...(status.workExpiresAt !== undefined ? { workExpiresAt: status.workExpiresAt ?? undefined } : {}) };
        } else value = await botApi<RunPage>(projectId, path, "GET", undefined, controller.signal, { conversationId });
        if (controller.signal.aborted || generation !== readGeneration.current) return;
        known = value;
        setRecent(value); setReadError(""); retryDelay = 1_500;
        const remaining = value.runs.filter(botRunProgress);
        if (watching && remaining.length === 1) {
          queuePolls = 0;
          timer = setTimeout(() => { void read(); }, 0);
        } else if (remaining.some(run => run.status === "running" || run.settling)) {
          queuePolls = 0;
          timer = setTimeout(() => { void read(); }, 1_500);
        } else if (value.runs.some(run => run.status === "queued")) {
          // Stagger waiting browsers so a burst of accepted requests does not
          // turn into a synchronous burst of cross-host status requests.
          const interval = 1_500 * 2 ** Math.min(queuePolls++, 2);
          timer = setTimeout(() => { void read(); }, interval * (0.8 + 0.2 * Math.random()));
        } else queuePolls = 0;
      } catch (failure) {
        if (!controller.signal.aborted && generation === readGeneration.current) {
          setReadError(failure instanceof Error ? failure.message : currentInterfaceText()("botReadMessagesFailed"));
          timer = setTimeout(() => { void read(!known); }, retryDelay);
          retryDelay = Math.min(30_000, retryDelay * 2);
        }
      } finally {
        reading = false;
        if (!controller.signal.aborted) {
          setLoading(false);
          if (refreshPending) { refreshPending = false; void read(true); }
        }
      }
    };
    const resume = () => { if (!document.hidden) void read(true); };
    void read(true);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      controller.abort(); clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [projectId, path, conversationId, refresh, accepted]);

  const loadEarlier = async () => {
    if (!conversationId || !earlierCursor || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const page = await botApi<RunPage>(projectId, path, "GET", undefined, undefined, { conversationId, before: earlierCursor });
      setOlder(previous => ({ runs: [...page.runs, ...(previous?.runs ?? [])], before: page.before }));
    } catch (failure) { setError(failure instanceof Error ? failure.message : tr("botEarlierMessagesFailed")); }
    finally { setLoadingEarlier(false); }
  };
  const uploadFiles = async (additions: File[]) => {
    if (submitting.current || pending || upload.current || !additions.length) return false;
    if (files.length + additions.length > maxBotFileCount || totalBytes(files) + totalBytes(additions) > maxBotInputBytes)
      throw new Error(tr("botFileLimit", { count: maxBotFileCount, size: maxBotInputBytes / (1024 * 1024) }));
    const invalid = additions.find(file => !isBotAttachmentName(file.name));
    if (invalid) throw new Error(tr("botInvalidAttachment", { name: invalid.name }));
    const controller = new AbortController();
    upload.current = controller;
    setUploadingCount(additions.length); setError("");
    try {
      for (const [index, file] of additions.entries()) {
        const response = await uploadPreparedAttachment("/api/attachments?operation=upload",
          { name: file.name, mimeType: file.type || "application/octet-stream", content: file }, projectId, controller.signal);
        if (!response.ok) throw new Error(`${file.name}：${await readAttachmentUploadError(response)}`);
        const { name, relativePath } = await response.json() as { name: string; relativePath: string };
        if (controller.signal.aborted) return false;
        setFiles(current => [...current, { name, path: relativePath, size: file.size }]);
        setUploadingCount(additions.length - index - 1);
      }
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      throw error;
    } finally {
      upload.current = null;
      if (!controller.signal.aborted) setUploadingCount(0);
    }
  };
  const submit = async () => {
    if (!message || !conversationId || submitting.current || upload.current || sending || pending || loading || (external && bot.state !== "live")) return;
    if (external && !sameAttempt && !bot.freeInvitation && suggestedMaximum === 0) return;
    const freeOnly = sameAttempt ? sameAttempt.freeOnly : !!bot.freeInvitation;
    const units = sameAttempt ? sameAttempt.maximum : external ? freeOnly ? 1 : maximum ? Number(maximum) : suggestedMaximum : 0;
    if (external && (!Number.isSafeInteger(units) || units < 1 || units > 1e12)) {
      setError(tr("botInvalidLimit")); return;
    }
    const attempt = sameAttempt ?? { id: createClientId(), text: message, attachmentOnly, maximum: units, configuredMaximum: maximum, files, quote, freeOnly };
    updateBotDraft(scope, draft => ({ ...draft, attempt }));
    const command = { requestId: attempt.id, text: message, conversationId,
      ...(files.length ? { projectFiles: files.map(file => file.path) } : {}),
      ...(external ? { maximum: units, ...(freeOnly ? { freeOnly: true } : {}), ...(quote ? { replyTo: quote.id } : {}) } : {}) };
    submitting.current = true; setSending(true); setError("");
    try {
      const { run } = await botApi<{ run: BotRunView }>(projectId, path, "POST", command);
      readGeneration.current++;
      setRecent(items => ({ ...items, runs: [...items.runs.filter(item => item.id !== run.id), { ...run, message: run.message ?? message }] }));
      onSent();
      updateBotDraft(scope, draft => draft.attempt?.id !== attempt.id ? draft : {
        text: draft.text === text ? "" : draft.text.startsWith(text.trimEnd() + "\n")
          ? draft.text.slice(text.trimEnd().length + 1) : draft.text,
        files: draft.files === files ? [] : draft.files,
        quote: draft.quote === quote ? undefined : draft.quote,
      });
      setRefresh(value => value + 1);
    } catch (failure) { setError(failure instanceof Error ? failure : tr("botSendFailed")); }
    finally { submitting.current = false; setSending(false); }
  };
  const stop = async () => {
    if (!pending || stopping) return;
    setStopping(true);
    try { await botApi(projectId, `${path}/${pending.id}`, "DELETE"); setRefresh(value => value + 1); }
    catch (failure) { setError(failure instanceof Error ? failure.message : tr("botStopFailed")); }
    finally { setStopping(false); }
  };
  const accept = async () => {
    setSending(true); setError("");
    try { await botApi(projectId, `${target}/accept`, "POST", {}); onAccept(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : tr("botInviteActionFailed")); }
    finally { setSending(false); }
  };
  return {
    external, target, text, setText, files, uploadFiles, uploadingCount, retrying: !!sameAttempt,
    remainingCount: maxBotFileCount - files.length,
    remove: (path: string) => { setFiles(items => items.filter(item => item.path !== path)); setError(""); },
    appendText, quote, setQuote: (value: typeof quote) => updateBotDraft(scope, draft => ({ ...draft, quote: value })),
    error: error || readError, setError, loading, sending, stopping, accepted, accept, pending, submit, stop, refreshConversation,
    runs: [...(older?.runs ?? []).filter(previous => !recent.runs.some(run => run.id === previous.id)), ...recent.runs],
    workExpiresAt: recent.workExpiresAt,
    loadEarlier: earlierCursor ? loadEarlier : undefined, loadingEarlier,
    download: (id: string, index: number) => botApiUrl(projectId, `${path}/${id}/files/${index}`),
  };
}
