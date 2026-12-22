import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
/** Fixed OS queries only. Never interpolate user-supplied command text. */
export type ProcessCommand = (executable: string, args: string[], timeoutMs?: number) => Promise<string>;
export const processCommand: ProcessCommand = async (executable, args, timeoutMs = 8000) => {
  const { stdout } = await execute(executable, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
  return stdout;
};
