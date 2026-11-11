import type { posix } from "node:path";
export function pathApi(value: string): typeof posix;
export function isNativeAbsolutePath(value: string): boolean;
export function normalizeProjectPath(value: string): string;
export function projectRelativePath(root: string, target: string): string | undefined;
