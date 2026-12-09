import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Writable } from "node:stream";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { controlDatabaseFile, controlPlane } from "../app/core/control-plane/index.ts";
import { hostStateDir } from "../app/core/paths.ts";
import { ownerPasswordMinLength } from "../app/shared/identity.ts";

// Credentials never appear in argv, logs or a server recovery endpoint.
let muted = false;
if(!existsSync(controlDatabaseFile)) throw new Error(`No existing Pinory identity database at ${controlDatabaseFile}. Check PINORY_HOME.`);
const plane=controlPlane();
if(plane.identity.managed || !plane.identity.initialized){plane.database.close();throw new Error('This host has no recoverable local sign-in. Use its account system or finish initial setup.');}
const output = new Writable({ write(chunk, _encoding, done) { if (!muted) stdout.write(chunk); done(); } });
const input = createInterface({ input: stdin, output, terminal: Boolean(stdin.isTTY) });
try {
  let username: string | undefined, password: string | undefined;
  if (stdin.isTTY) {
    console.log(`Recover local sign-in: ${controlDatabaseFile}`);
    username = (await input.question(`Sign-in name [${plane.identity.ownerIdentity().username}]: `)).trim() || plane.identity.ownerIdentity().username;
    stdout.write(`New password (at least ${ownerPasswordMinLength} characters): `); muted = true;
    try { password = await input.question("");stdout.write("\nConfirm new password: ");if(await input.question("")!==password)throw new Error('Passwords do not match'); } finally { muted = false; stdout.write("\n"); }
  } else {
    const lines = input[Symbol.asyncIterator]();
    username = (await lines.next()).value; password = (await lines.next()).value;
  }
  if (typeof username !== "string" || typeof password !== "string") throw new Error("需要两行标准输入：账号、新密码");
    await plane.identity.recover(username, password);
    rmSync(join(hostStateDir, "owner-setup-code"), { force: true });
    console.log("Local sign-in restored. Previous sessions have been revoked.");
} finally { input.close(); plane.database.close(); }
