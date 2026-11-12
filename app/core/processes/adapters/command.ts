import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
/** Fixed OS queries only. Never interpolate user-supplied command text. */
export type ProcessCommand = (executable: string, args: string[]) => Promise<string>;
export const processCommand: ProcessCommand = async (executable, args) => {
  const { stdout } = await execute(executable, args, { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 });
  return stdout;
};
