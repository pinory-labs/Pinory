import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { appUiDependencies } from "../../scripts/app-ui-dependencies.mjs";
import { ensureAppUiDependencies } from "../../scripts/install-bundled-extension-dependencies.mjs";

function fixture(t, separateUi) {
  const root = mkdtempSync(join(tmpdir(), "pinory-ui-deps-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, "app");
  const owner = separateUi ? join(app, "ui") : app;
  const write = (path, value) => {
    mkdirSync(join(owner, path, ".."), { recursive: true });
    writeFileSync(join(owner, path), JSON.stringify(value));
  };
  const manifest = { name: "example", devDependencies: { react: "19.3.1" } };
  const react = { version: "19.3.1", integrity: "fixture" };
  const packages = { "node_modules/react": react, "node_modules/scheduler": { version: "1.0.0" } };
  write("package.json", manifest);
  write("package-lock.json", { lockfileVersion: 3, packages: {
    "": manifest, ...packages, "node_modules/other-platform": { optional: true }
  } });
  const install = t.mock.fn((directory, options) => {
    assert.equal(directory, owner);
    assert.deepEqual(options, { development: true });
    write("node_modules/.package-lock.json", { packages });
    write("node_modules/react/package.json", { name: "react", version: react.version });
    write("node_modules/scheduler/package.json", { name: "scheduler", version: "1.0.0" });
  });
  return { app, owner, write, install, prepare: () => ensureAppUiDependencies(app, install) };
}

test("a separate UI package is prepared once and never resolves React from the host", t => {
  const { prepare, owner, install } = fixture(t, true);
  const plugin = appUiDependencies(prepare());
  prepare();
  assert.equal(install.mock.callCount(), 1);
  const check = id => plugin.generateBundle({}, { entry: { type: "chunk", fileName: "main.js", modules: { [id]: {} } } });
  check(join(realpathSync(owner), "node_modules/react/index.js"));
  assert.throws(() => check("/host/node_modules/react/index.js"), /not the App's react/);
  assert.throws(() => check("/host/node_modules/mobx/index.js"), /declare and install mobx/);
});

test("App-root production installs, stale trees and missing direct packages are repaired", t => {
  const { prepare, write, owner, install } = fixture(t, false);
  write("node_modules/.package-lock.json", { packages: {} });
  prepare();
  prepare();
  assert.equal(install.mock.callCount(), 1);
  write("node_modules/react/package.json", { name: "react", version: "18.0.0" });
  prepare();
  rmSync(join(owner, "node_modules/react/package.json"));
  prepare();
  assert.equal(install.mock.callCount(), 3);
});

test("UI manifest drift fails before npm can replace the existing installation", t => {
  const { prepare, write, install } = fixture(t, true);
  write("package.json", { name: "example", devDependencies: { react: "20.0.0" } });
  assert.throws(prepare, /devDependencies.react does not match/);
  assert.equal(install.mock.callCount(), 0);
});
