import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Missing files use defaults; malformed or unreadable data must never be overwritten as defaults. */
export function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Cannot read JSON file: ${file}`, { cause: error });
  }
}

/** Replace a complete document with one rename, and reject linked destination files. */
export function writeJsonAtomic(file: string, value: unknown, options: { compact?: boolean } = {}): void {
  const serialized = JSON.stringify(value, null, options.compact ? undefined : 2);
  if (serialized === undefined) throw new Error(`Value cannot be stored as JSON: ${file}`);
  try {
    if (lstatSync(file).isSymbolicLink()) throw new Error(`JSON destination must not be a link: ${file}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.partial`;
  try {
    writeFileSync(temporary, `${serialized}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}
