import { existsSync, renameSync, rmSync } from "node:fs";

/** Publish only a fully extracted and registered program; failed preparation keeps the old one. */
export function publishBrowserDirectory(stage, target) {
  const previous = `${target}.replaced`;
  rmSync(previous, { recursive: true, force: true });
  const replacing = existsSync(target);
  if (replacing) renameSync(target, previous);
  try { renameSync(stage, target); }
  catch (error) { if (replacing) renameSync(previous, target); throw error; }
  rmSync(previous, { recursive: true, force: true });
}
