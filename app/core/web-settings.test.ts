import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isWebHostAllowed, readWebAccessSettings } from "./web-settings.ts";

function fixture(t: test.TestContext, web?: unknown): string {
  const directory = mkdtempSync(join(tmpdir(), "pinory-web-settings-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "settings.json");
  if (web !== undefined) writeFileSync(file, JSON.stringify({ defaultModel: "preserved", pinory: { web } }));
  return file;
}

test("missing global config preserves local computer and IP access", t => {
  const settings = readWebAccessSettings(fixture(t), ["localhost", "test-pc", "192.168.1.2", "[::1]"]);
  for (const host of ["localhost:30142", "TEST-PC.:30142", "192.168.1.2:30143", "[::1]:30143"]) {
    assert.equal(isWebHostAllowed(host, settings), true, host);
  }
  assert.equal(isWebHostAllowed("unlisted.example", settings), false);
});

test("default local access works through published container ports without NAS-specific config", t => {
  // Only container-local entries are discoverable, never the host NAS aliases.
  for (const web of [undefined, {}, { allowLocalHosts: true, allowedHosts: [], deniedHosts: [] }]) {
    const settings = readWebAccessSettings(fixture(t, web), ["localhost", "container-id", "172.17.0.2"]);
    for (const host of ["fnos:30143", "FNOS.:30143", "another-nas:30143", "fnos.local:30143",
      "nas.home.arpa:30143", "192.168.1.100:30143", "100.87.243.39:30143", "203.0.113.10:30143",
      "[fd00::1]:30143", "[2001:db8::1]:30143"]) {
      assert.equal(isWebHostAllowed(host, settings), true, host);
    }
    for (const host of ["attacker.example", "fnos.local.attacker.example", "evilhome.arpa", "-bad", "bad-", "bad_name"]) {
      assert.equal(isWebHostAllowed(host, settings), false, host);
    }
  }
});

test("explicit strict and deny rules override automatic NAS names and addresses", t => {
  const local = readWebAccessSettings(fixture(t, { deniedHosts: ["fnos", ".local", "192.168.1.100", "[fd00::1]"] }), []);
  const strict = readWebAccessSettings(fixture(t, { allowLocalHosts: false, allowedHosts: ["studio.pinory.example"] }), []);
  for (const host of ["fnos:30143", "fnos.local", "192.168.1.100:30143", "[fd00::1]:30143"]) {
    assert.equal(isWebHostAllowed(host, local), false, host);
    assert.equal(isWebHostAllowed(host, strict), false, host);
  }
  assert.equal(isWebHostAllowed("studio.pinory.example", strict), true);
});

test("unified allow and deny patterns override automatic local entries", t => {
  const settings = readWebAccessSettings(fixture(t, {
    allowedHosts: [" .Team.Example ", "pinory.example"],
    deniedHosts: ["blocked.team.example", "test-pc", "192.168.1.2"]
  }), ["localhost", "test-pc", "192.168.1.2"]);
  for (const host of ["team.example", "sub.team.example", "pinory.example:30142", "localhost"]) {
    assert.equal(isWebHostAllowed(host, settings), true, host);
  }
  for (const host of ["evilteam.example", "blocked.team.example", "test-pc", "192.168.1.2", "pinory.example.attacker"]) {
    assert.equal(isWebHostAllowed(host, settings), false, host);
  }
});

test("strict configured hosts can exclude localhost and IP access", t => {
  const settings = readWebAccessSettings(fixture(t, { allowLocalHosts: false, allowedHosts: ["pinory.example"] }), ["localhost", "127.0.0.1"]);
  assert.equal(isWebHostAllowed("pinory.example", settings), true);
  assert.equal(isWebHostAllowed("localhost", settings), false);
  assert.equal(isWebHostAllowed("127.0.0.1", settings), false);
  const closed = readWebAccessSettings(fixture(t, { allowLocalHosts: false }), ["localhost"]);
  assert.equal(isWebHostAllowed("localhost", closed), false);
});

test("deny rules take priority over explicitly allowing every host", t => {
  const settings = readWebAccessSettings(fixture(t, { allowedHosts: ["*"], deniedHosts: [".blocked.example"] }), []);
  assert.equal(isWebHostAllowed("any.example", settings), true);
  assert.equal(isWebHostAllowed("blocked.example", settings), false);
  assert.equal(isWebHostAllowed("sub.blocked.example", settings), false);
});

test("malformed host headers cannot bypass the rules", () => {
  const settings = { allowedHosts: ["*"], deniedHosts: [] };
  for (const host of [undefined, "", "user@localhost", "localhost/path", "localhost#fragment", "localhost?query", "localhost\\evil", "localhost evil", "[broken"]) {
    assert.equal(isWebHostAllowed(host, settings), false, host);
  }
});

test("invalid config fails visibly without opening access or modifying the file", t => {
  for (const web of [null, "invalid", { allowLocalHosts: "yes" }, { allowedHosts: true }, { deniedHosts: [1] },
    { allowedHosts: ["https://pinory.example"] }, { allowedHosts: ["pinory.example:080"] }, { allowedHosts: ["[::1]:80"] }]) {
    assert.throws(() => readWebAccessSettings(fixture(t, web), []), /pinory\.web/);
  }
  const file = fixture(t);
  for (const settings of [null, [], "invalid", { pinory: null }, { pinory: [] }, { pinory: "invalid" }]) {
    writeFileSync(file, JSON.stringify(settings));
    assert.throws(() => readWebAccessSettings(file, []), /must be an object/);
  }
  writeFileSync(file, "{broken");
  assert.throws(() => readWebAccessSettings(file, []), /Cannot read Pinory web access settings/);
});
