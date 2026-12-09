import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { fileURLToPath } from "node:url";

const stdout = openSync(process.argv[2], "a");
try {
  const stderr = openSync(process.argv[3], "a");
  try {
    const child = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("../app/server/server.ts", import.meta.url))], {
      stdio: ["ignore", stdout, stderr], detached: true, windowsHide: true
    });
    await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
    child.unref();
  } finally { closeSync(stderr); }
} finally { closeSync(stdout); }
