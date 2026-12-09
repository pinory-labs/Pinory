import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// Host locks serialize UI, Agent and scheduled calls, including separate Workers.
export async function withHistory(context, update, { readOnly = false } = {}) {
  const lease = await context.pinory.locks.acquire("calculation-history", { wait: true });
  const directory = context.pinory.data.default;
  const file = join(directory, "calculations.json");
  try {
    let state;
    try { state = JSON.parse(await readFile(file, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; state = { results: [], jobs: [] }; }
    const result = await update(state);
    if (readOnly) return result;
    await mkdir(directory, { recursive: true });
    const stage = file + "." + randomUUID();
    try { await writeFile(stage, JSON.stringify(state)); await rename(stage, file); }
    finally { await rm(stage, { force: true }); }
    return result;
  } finally { await context.pinory.locks.release(lease); }
}

export function history(context) {
  return withHistory(context, state => ({ results: state.results, jobs: state.jobs }), { readOnly: true });
}
