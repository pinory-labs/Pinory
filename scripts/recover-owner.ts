import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Writable } from "node:stream";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { controlPlane } from "../app/core/control-plane/index.ts";
import { hostStateDir } from "../app/core/paths.ts";
import { ownerPasswordMinLength } from "../app/shared/identity.ts";

// Credentials never appear in argv, logs or a server recovery endpoint.
let muted = false;
const output = new Writable({ write(chunk, _encoding, done) { if (!muted) stdout.write(chunk); done(); } });
const input = createInterface({ input: stdin, output, terminal: Boolean(stdin.isTTY) });
try {
  let username: string | undefined, password: string | undefined;
  if (stdin.isTTY) {
    console.log(`本机所有者恢复。新密码至少 ${ownerPasswordMinLength} 字符，输入时不显示。`);
    username = await input.question("账号：");
    stdout.write("新密码："); muted = true;
    try { password = await input.question(""); } finally { muted = false; stdout.write("\n"); }
  } else {
    const lines = input[Symbol.asyncIterator]();
    username = (await lines.next()).value; password = (await lines.next()).value;
  }
  if (typeof username !== "string" || typeof password !== "string") throw new Error("需要两行标准输入：账号、新密码");
  const plane = controlPlane();
  try {
    await plane.identity.recover(username, password);
    rmSync(join(hostStateDir, "owner-setup-code"), { force: true });
    console.log("本机所有者已恢复；所有旧登录会话已撤销。");
  } finally { plane.database.close(); }
} finally { input.close(); }
