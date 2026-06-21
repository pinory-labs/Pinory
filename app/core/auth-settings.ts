import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { appHomeDir } from "./paths.ts";

export type AppAuthMode = "none" | "token" | "password";

export type AppAuthSettings = {
  mode: AppAuthMode;
  token: string;
  username: string;
  passwordSalt: string;
  passwordHash: string;
  sessionSecret: string;
};

export const authSettingsFile = join(appHomeDir, "piagentui-auth.json");

const defaultUsername = "admin";
const defaultPassword = "admin123";

export function readAppAuthSettings(): AppAuthSettings {
  const existing = readSettingsFile();
  const mode = readAuthMode(existing.mode);
  const token = readNonEmptyString(existing.token) ?? randomSecret();
  const username = readNonEmptyString(existing.username) ?? defaultUsername;
  const passwordSalt = readNonEmptyString(existing.passwordSalt) ?? randomSecret();
  const passwordHash = readNonEmptyString(existing.passwordHash) ?? hashPassword(defaultPassword, passwordSalt);
  const sessionSecret = readNonEmptyString(existing.sessionSecret) ?? randomSecret();
  const settings: AppAuthSettings = { mode, token, username, passwordSalt, passwordHash, sessionSecret };
  if (!settingsEqual(existing, settings)) writeAppAuthSettings(settings);
  return settings;
}

export function verifyAppPassword(settings: AppAuthSettings, username: string, password: string): boolean {
  if (username !== settings.username) return false;
  const inputHash = hashPassword(password, settings.passwordSalt);
  return safeEqual(inputHash, settings.passwordHash);
}

export function verifyAuthToken(settings: AppAuthSettings, token: string): boolean {
  return safeEqual(token, settings.token);
}

function writeAppAuthSettings(settings: AppAuthSettings): void {
  mkdirSync(dirname(authSettingsFile), { recursive: true });
  writeFileSync(authSettingsFile, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

function readSettingsFile(): Partial<AppAuthSettings> {
  if (!existsSync(authSettingsFile)) return {};
  try {
    const parsed = JSON.parse(readFileSync(authSettingsFile, "utf8")) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Partial<AppAuthSettings> : {};
  } catch {
    return {};
  }
}

function settingsEqual(existing: Partial<AppAuthSettings>, next: AppAuthSettings): boolean {
  return existing.mode === next.mode &&
    existing.token === next.token &&
    existing.username === next.username &&
    existing.passwordSalt === next.passwordSalt &&
    existing.passwordHash === next.passwordHash &&
    existing.sessionSecret === next.sessionSecret;
}

function readAuthMode(value: unknown): AppAuthMode {
  return value === "none" || value === "password" || value === "token" ? value : "token";
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function randomSecret(): string {
  return randomBytes(32).toString("hex");
}

function hashPassword(password: string, salt: string): string {
  return pbkdf2Sync(password, salt, 100_000, 32, "sha256").toString("hex");
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}
