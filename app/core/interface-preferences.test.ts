import assert from "node:assert/strict";
import test from "node:test";
import { InterfacePreferenceStore } from "./interface-preferences.ts";
import { openControlPlane } from "./control-plane/index.ts";

function store() {
  const { database, projects } = openControlPlane(":memory:");
  for (const id of ["project-a", "project-b"]) projects.create({ id, path: id, name: id, summary: "" });
  return { database, projects, preferences: new InterfacePreferenceStore(database) };
}

test("language preference resolves per identity through project, global and system layers", () => {
  const fixture = store();
  try {
    const { preferences, database } = fixture;
    assert.deepEqual(preferences.read("user-a", "project-a"), {
      preference: "en", source: "system", configured: false, projectConfigured: false,
    });
    assert.deepEqual(preferences.read("user-a", "project-b"), {
      preference: "en", source: "system", configured: false, projectConfigured: false,
    });

    preferences.save("user-a", "global", "zh-CN");
    assert.deepEqual(preferences.read("user-a", "project-a"), {
      preference: "zh-CN", source: "global", configured: true, projectConfigured: false,
    });
    assert.deepEqual(preferences.read("user-a", "project-b"), {
      preference: "zh-CN", source: "global", configured: true, projectConfigured: false,
    });

    preferences.save("user-a", "project", "de", "project-a");
    assert.deepEqual(preferences.read("user-a", "project-a"), {
      preference: "de", source: "project", configured: true, projectConfigured: true,
    });
    preferences.save("user-a", "global", "fr", "project-a");
    assert.deepEqual(preferences.read("user-a", "project-a"), {
      preference: "de", source: "project", configured: true, projectConfigured: true,
    });
    assert.deepEqual(preferences.read("user-a", "project-b"), {
      preference: "fr", source: "global", configured: true, projectConfigured: false,
    });
    assert.deepEqual(preferences.read("user-b", "project-a"), {
      preference: "en", source: "system", configured: false, projectConfigured: false,
    });

    const followed = preferences.clearProject("user-a", "project-a");
    assert.deepEqual(followed, {
      preference: "fr", source: "global", configured: true, projectConfigured: false,
    });
    assert.equal(database.sql.prepare("SELECT count(*) AS count FROM interface_project_preferences").get()?.count, 0);
  } finally {
    fixture.database.close();
  }
});

test("project choices cascade on project deletion and language tags are validated", () => {
  const fixture = store();
  try {
    const { preferences, database } = fixture;
    assert.throws(() => preferences.save("user-a", "global", "not a locale"), /language/i);
    assert.throws(() => preferences.save("user-a", "project", "zh-CN"), /requires a project/i);
    preferences.save("user-a", "project", "system", "project-a");
    fixture.projects.remove("project-a");
    assert.equal(database.sql.prepare("SELECT count(*) AS count FROM interface_project_preferences").get()?.count, 0);
  } finally {
    fixture.database.close();
  }
});

test("extension languages follow user, project and package, independently of the host language", t => {
  const { database, projects, preferences } = store();
  t.after(() => database.close());
  const set = (key: string, tag: string | null) => preferences.saveExtension("a", "project-a", key, tag);
  assert.equal(set("theme/example", "en"), false);
  assert.equal(set("plugin/example", "invalid tag"), false);
  assert.equal(set("plugin/example", "system"), false);
  assert.ok(set("plugin/example", "de"));
  assert.ok(set("app/example", "zh-CN"));
  preferences.clearProject("a", "project-a");
  assert.deepEqual(preferences.extensions("a", "project-a"), { "plugin/example": "de", "app/example": "zh-CN" });
  assert.deepEqual(preferences.extensions("b", "project-a"), {});
  assert.deepEqual(preferences.extensions("a", "project-b"), {});
  assert.ok(set("app/example", null));
  assert.deepEqual(preferences.extensions("a", "project-a"), { "plugin/example": "de" });
  projects.remove("project-a");
  assert.deepEqual(preferences.extensions("a", "project-a"), {});
  database.checkIntegrity();
});
