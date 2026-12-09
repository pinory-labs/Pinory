import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { calculate, calculateInput } from "./business.mjs";
import { withHistory, history } from "./history.mjs";

export const queueInput = calculateInput.extend({ delayMs: z.number().int().min(1000).max(60000).default(5000) });
const plan = (pinory, job) => pinory.background.schedule({
  serviceId: "calculations", planId: job.id, dueAt: job.dueAt, payload: { id: job.id }, retry: "safe"
});

export async function queueCalculation(context, input) {
  const { delayMs, ...values } = queueInput.parse(input);
  const job = { id: randomUUID(), dueAt: Date.now() + delayMs, values, status: "queued" };
  await withHistory(context, state => {
    if (state.jobs.filter(value => value.status === "queued").length >= 20) throw Error("Background queue is full");
    state.jobs = [...state.jobs.slice(-99), job];
  });
  // Persist first. A registration error must not cause a second business write.
  try { const receipt = await plan(context.pinory, job); return { ...job, registered: receipt.scheduled }; }
  catch { return { ...job, registered: false }; }
}

export async function registerCalculations({ context }) {
  const state = await history(context);
  for (const job of state.jobs) if (job.status === "queued") await plan(context.pinory, job);
}

export async function runCalculation({ body, context, signal }) {
  signal?.throwIfAborted();
  const state = await history(context);
  const job = state.jobs.find(value => value.id === body.payload.id);
  if (!job || job.status !== "queued") return { nextRunAt: null };
  // Calculation has no external side effect. The stable job ID deduplicates its
  // history record when a safe retry follows a process interruption.
  await calculate(context, job.values, job.id);
  await withHistory(context, state => {
    const current = state.jobs.find(value => value.id === job.id);
    if (current) current.status = "completed";
  });
  return { nextRunAt: null };
}
