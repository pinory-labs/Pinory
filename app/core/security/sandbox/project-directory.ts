import { existsSync, lstatSync } from "node:fs";
import { resolve } from "node:path";

/** .pi is an ordinary project directory; do not let a link replace its root. */
export function assertProjectDirectory(project: string): void {
  const directory = resolve(project, ".pi");
  if (!existsSync(directory)) return;
  const stat = lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("项目 .pi 目录不能是链接或普通文件，隔离执行已阻止");
}
