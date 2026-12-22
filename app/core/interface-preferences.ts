import type { ControlDatabase } from "./control-plane/database.ts";
import { defaultInterfaceLanguage, isInterfaceLocaleTag, type ExtensionLanguageKey,
  type InterfaceLanguagePreferenceScope, type InterfacePreferenceState } from "../shared/interface-locales.ts";

function assertPreference(value: unknown): asserts value is string {
  if (value !== "system" && (typeof value !== "string" || !isInterfaceLocaleTag(value))) {
    throw new Error("Unsupported interface language");
  }
}

/**
 * Durable interface-language choices belong to the authenticated Pinory
 * identity. The project row is an override; it never replaces the account
 * default and is removed when a project is switched back to the global choice.
 */
export class InterfacePreferenceStore {
  private readonly database: ControlDatabase;

  constructor(database: ControlDatabase) {
    this.database = database;
  }

  read(userId: string, projectId?: string): Omit<InterfacePreferenceState, "projectId" | "extensions"> {
    const project = projectId
      ? this.database.sql.prepare(
        "SELECT language FROM interface_project_preferences WHERE user_id=? AND project_id=?"
      ).get(userId, projectId) as { language?: unknown } | undefined
      : undefined;
    if (typeof project?.language === "string") {
      return {
        preference: project.language,
        source: "project",
        configured: true,
        projectConfigured: true,
      };
    }
    const global = this.database.sql.prepare(
      "SELECT language FROM interface_global_preferences WHERE user_id=?"
    ).get(userId) as { language?: unknown } | undefined;
    if (typeof global?.language === "string") {
      return {
        preference: global.language,
        source: "global",
        configured: true,
        projectConfigured: false,
      };
    }
    return {
      preference: defaultInterfaceLanguage,
      source: "system",
      configured: false,
      projectConfigured: false,
    };
  }

  extensions(userId: string, projectId: string): Record<ExtensionLanguageKey, string> {
    const rows = this.database.sql.prepare(
      "SELECT extension, language FROM interface_extension_preferences WHERE project_id=? AND user_id=?"
    ).all(projectId, userId);
    return Object.fromEntries(rows.map(row => [String(row.extension), String(row.language)]));
  }

  saveExtension(userId: string, projectId: string, key: unknown, language: unknown) {
    if (typeof key !== "string" || !/^(app|plugin)\/[^\s\p{Cc}]{1,256}$/u.test(key) ||
        language !== null && (typeof language !== "string" || !isInterfaceLocaleTag(language))) return false;
    return this.database.transaction(() => {
      if (language === null) {
        this.database.sql.prepare(
          "DELETE FROM interface_extension_preferences WHERE project_id=? AND user_id=? AND extension=?"
        ).run(projectId, userId, key);
      } else {
        const other = this.database.sql.prepare(
          "SELECT count(*) AS total FROM interface_extension_preferences WHERE project_id=? AND user_id=? AND extension<>?"
        ).get(projectId, userId, key);
        if (Number(other?.total) >= 256) return false;
        this.database.sql.prepare(`
          INSERT INTO interface_extension_preferences(project_id,user_id,extension,language) VALUES (?,?,?,?)
          ON CONFLICT(project_id,user_id,extension) DO UPDATE SET language=excluded.language
        `).run(projectId, userId, key, language);
      }
      this.database.audit("interface-language.extension", projectId, "succeeded", userId);
      return true;
    });
  }

  save(userId: string, scope: InterfaceLanguagePreferenceScope, preference: unknown, projectId?: string) {
    assertPreference(preference);
    if (scope === "project" && !projectId) throw new Error("Project language preference requires a project");
    const now = Date.now();
    this.database.transaction(() => {
      if (scope === "project") {
        this.database.sql.prepare(`
          INSERT INTO interface_project_preferences(user_id,project_id,language,updated_at)
          VALUES (?,?,?,?)
          ON CONFLICT(user_id,project_id) DO UPDATE SET language=excluded.language,updated_at=excluded.updated_at
        `).run(userId, projectId!, preference, now);
      } else {
        this.database.sql.prepare(`
          INSERT INTO interface_global_preferences(user_id,language,updated_at)
          VALUES (?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET language=excluded.language,updated_at=excluded.updated_at
        `).run(userId, preference, now);
      }
      this.database.audit("interface-language.save", projectId ?? "global", "succeeded", userId);
    });
    return this.read(userId, projectId);
  }

  clearProject(userId: string, projectId: string) {
    this.database.transaction(() => {
      this.database.sql.prepare(
        "DELETE FROM interface_project_preferences WHERE user_id=? AND project_id=?"
      ).run(userId, projectId);
      this.database.audit("interface-language.clear-project", projectId, "succeeded", userId);
    });
    return this.read(userId, projectId);
  }
}

export function validateInterfaceLanguagePreference(value: unknown): string {
  assertPreference(value);
  return value;
}
