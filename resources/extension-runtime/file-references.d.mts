export type SharedFileReference = string;
export function sharedFileReferenceRoot(id: string): SharedFileReference;
export function createSharedFileReference(id: string, relativePath?: string): SharedFileReference;
export function parseSharedFileReference(value: string): { id: string; relativePath: string } | undefined;
export function createExtensionDataReference(kind: "app" | "plugin" | "skill", id: string, scope: "project" | "global" | "system" | "globalDefaults" | "systemDefaults", relativePath?: string): string;
export function parseExtensionDataReference(value: string): { kind: "app" | "plugin" | "skill"; id: string; scope: "project" | "global" | "system" | "globalDefaults" | "systemDefaults"; relativePath: string } | undefined;
export function isNativeAbsolutePath(value: string): boolean;
export function normalizeProjectPath(value: string): string;
