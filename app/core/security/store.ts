import { readJsonFile, writeJsonAtomic } from "../json-file.ts";
import type { SecurityGrant, SecurityGrantStore } from "./types.ts";

export function createJsonGrantStore(filePath: string): SecurityGrantStore {
  return {
    load(): SecurityGrant[] {
      const value = readJsonFile(filePath);
      if (value === undefined) return [];
      if (!Array.isArray(value) || !value.every(isGrant)) throw new Error(`Invalid security grants: ${filePath}`);
      return value;
    },
    save(grants: SecurityGrant[]): void {
      writeJsonAtomic(filePath, grants);
    }
  };
}

export function isGrant(value: unknown): value is SecurityGrant {
  if (!value || typeof value !== "object") return false;
  const grant = value as Partial<SecurityGrant>;
  return typeof grant.id === "string"
    && (grant.effect === "allow" || grant.effect === "deny")
    && ["once", "session", "task", "project", "installation", "permanent"].includes(grant.scope ?? "")
    && typeof grant.capability === "string"
    && typeof grant.principalId === "string"
    && typeof grant.createdAt === "string";
}
