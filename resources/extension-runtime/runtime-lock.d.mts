export function withFilesystemLock<T>(target: string, action: () => Promise<T>, filesystem?: Pick<typeof import("node:fs"), "existsSync" | "mkdirSync" | "readFileSync" | "rmSync" | "statSync" | "writeFileSync">, parent?: string): Promise<T>;
export function withFilesystemLock(target: string, action: () => void, filesystem: undefined, parent: string, skipBusy: true): Promise<void>;
