export function hashExtensionPackage(root: string): Promise<string>;
export function hashNodeDependencyInputs(root: string, lockFile: string): Promise<string>;
export function readNodeDependencyInputs(root: string, lockFile: string): Promise<{ fingerprint: string; lockBytes: Buffer }>;
