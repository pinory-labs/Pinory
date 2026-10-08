import type { PinoryHostApi } from "../../../../plugin-runtime/pinory-host.ts";
import { readCustomTasks, updateStoredTask, type Task } from "./task-domain.ts";

type Work = Awaited<ReturnType<PinoryHostApi["agent"]["start"]>>;
const terminal = (work: Work) => ["completed", "failed", "cancelled"].includes(work.status);

/** A scheduled reply owns a durable address, independent of any open App view. */
export async function runSessionTask(api: PinoryHostApi, task: Task, text: string, signal?: AbortSignal, isCancelRequested?: () => Promise<boolean>) {
  const started = Date.now();
  const target = task.sessionTarget;
  if (!target?.sessionId) throw new Error("会话任务缺少目标会话，请重新确认任务设置");
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(30 * 60_000);
  const controller = new AbortController();
  const stop = AbortSignal.any([timeout, controller.signal, ...(signal ? [signal] : [])]);
  let checking = false, controlError: unknown;
  let requestId: string | undefined, targetError: unknown, targetConsumed = !target.createSession;
  let finish!: (work: Work) => void;
  let fail!: (error: unknown) => void;
  const completed = new Promise<Work>((resolve, reject) => { finish = resolve; fail = reject; });
  // Cancellation may fail while start() is still returning its receipt.
  void completed.catch(() => {});
  const update = (work: Work) => {
    if (!targetConsumed && ["running", "completed"].includes(work.status)) {
      targetConsumed = true;
      try {
        const stored = task.delivery === "current-session" ? readCustomTasks(api.cwd).find(item => item.id === task.id) : undefined;
        task.sessionTarget = { ...target, createSession: false };
        if (stored?.sessionTarget?.sessionId === target.sessionId) {
          updateStoredTask(api.cwd, task.id, { sessionTarget: { ...target, createSession: false } });
        }
      } catch (error) { targetError = error; }
    }
    if (terminal(work)) finish(work);
  };
  let cancellation: Promise<unknown> | undefined;
  const cancel = () => {
    if (requestId && !cancellation) cancellation = api.agent.cancel(requestId).then(work => { if (terminal(work)) finish(work); }).catch(fail);
  };
  const cancelTimer = isCancelRequested ? setInterval(() => {
    if (checking || stop.aborted) return;
    checking = true;
    void isCancelRequested().then(cancelled => { if (cancelled) controller.abort(); })
      .catch(error => { controlError = error; controller.abort(); }).finally(() => { checking = false; });
  }, 1000) : undefined;
  stop.addEventListener("abort", cancel, { once: true });
  try {
    await api.security.enforceExecution({ capability: "background-task", source: "task", operation: "task.run",
      resourceKind: "task", resource: task.id, taskId: task.id, sessionId: target.sessionId, background: true, signal: stop });
    stop.throwIfAborted();
    const accepted = await api.agent.start({ sessionId: target.sessionId, createSession: target.createSession,
      text, context: { taskId: task.id, taskTitle: task.title }, onUpdate: update });
    requestId = accepted.id;
    update(accepted);
    if (stop.aborted) cancel();
    const work = await completed;
    await cancellation;
    if (controlError) throw controlError;
    if (targetError) throw targetError;
    const result = work.result as { content?: Array<{ type: string; text?: string }> } | undefined;
    const message = result?.content?.filter(item => item.type === "text").map(item => item.text ?? "").join("\n").trim();
    const postponed = work.status === "failed" && /该会话已有 App 工作正在执行|会话正在执行，请等待完成/.test(work.error ?? "");
    return { ok: work.status === "completed" && !stop.aborted, postponed, message: timeout.aborted ? "会话任务执行超时（30 分钟）" : work.error ?? (message || (work.status === "completed" ? "completed" : "task stopped")),
      durationMs: Date.now() - started, exitCode: null, signal: signal?.aborted || controller.signal.aborted || work.status === "cancelled" && !timeout.aborted ? "SIGTERM" : null };
  } finally { stop.removeEventListener("abort", cancel); if (cancelTimer) clearInterval(cancelTimer); }
}
