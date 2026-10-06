import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeJsonAtomic } from "../brand-migration.ts";
import type { SecurityGrant, SecurityGrantStore } from "./types.ts";

export function createJsonGrantStore(filePath: string): SecurityGrantStore {
  return {
    load(): SecurityGrant[] {
      if (!existsSync(filePath)) return [];
      try {
        const value: unknown = JSON.parse(readFileSync(filePath, "utf8"));
        return Array.isArray(value) ? value.filter(isGrant) : [];
      } catch {
        return [];
      }
    },
    save(grants: SecurityGrant[]): void {
      mkdirSync(dirname(filePath), { recursive: true });
      writeJsonAtomic(filePath, grants);
    }
  };
}

function isGrant(value: unknown): value is SecurityGrant {
  if (!value || typeof value !== "object") return false;
  const grant = value as Partial<SecurityGrant>;
  return typeof grant.id === "string"
    && (grant.effect === "allow" || grant.effect === "deny")
    && typeof grant.scope === "string"
    && typeof grant.capability === "string"
    && typeof grant.principalId === "string"
    && typeof grant.createdAt === "string";
}
