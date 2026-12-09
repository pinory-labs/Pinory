import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseWorkspaceTheme } from "./workspace-theme.ts";
import { evaluateThemeProgram } from "./workspace-theme-evaluator.ts";
import type { ThemePrograms } from "./workspace-theme-program.ts";

test("both packages author the arrangement and edits against the same inputs", () => {
  const pack = (path: string) => {
    const { wide } = parseWorkspaceTheme(readFileSync(new URL(path, import.meta.url), "utf8"));
    const ui = wide!.ui!;
    const list = ui.panels.shortcuts!.children[0]!;
    assert.ok(list.node === "list" && list.scene?.edit);
    return { rules: ui.programs!, scene: list.scene, edit: list.scene.edit };
  };
  const desktop = pack("../workspace-themes/desktop/theme.json");
  const river = pack("../../docs/public/examples/workspace-themes/desktop.json");
  const input = [[800, 520], [84, 66, 9], [[0, 0, 120, 260]], ["a", "b"], null];
  const move = [[491, 293], [280, 150], [800, 520], [84, 66, 9], [], []];
  assert.deepEqual(evaluateThemeProgram(desktop.rules, desktop.edit.move, move), [465, 300]);
  assert.deepEqual(evaluateThemeProgram(river.rules, river.edit.move, move), [491, 293]);
  assert.equal(evaluateThemeProgram(desktop.rules, desktop.edit.move, [...move.slice(0, 5), [[465, 300]]]), null);
  const [area, positions] = evaluateThemeProgram(desktop.rules, desktop.scene.arrange, input) as [number[], number[][]];
  assert.equal(area[0], 800);
  assert.ok(positions.every(([x, y]) => x! % 93 === 0 && y! % 75 === 0 && (x! >= 129 || y! >= 269)));
  assert.deepEqual(evaluateThemeProgram(desktop.rules, desktop.edit.commit, [null, "b", [465, 300]]), { b: [465, 300] });
});

test("rules cannot resolve inherited properties or serialize more than their budget", () => {
  const rules: ThemePrograms = {
    read: { args: ["data", "key"], body: ["get", ["var", "data"], ["var", "key"]] },
    write: { args: ["data", "key"], body: ["set", ["var", "data"], ["var", "key"], true] },
    multiply: { args: [], body: ["map", ["range", 1024], "n", ["map", ["range", 1024], "m", ["add", ["var", "n"], ["var", "m"]]]] },
    amplify: { args: [], body: ["let", "items", ["range", 1024], ["map", ["range", 32], "n", ["var", "items"]]] },
  };
  assert.equal(evaluateThemeProgram(rules, "read", [{}, "toString"]), null);
  assert.equal(evaluateThemeProgram(rules, "read", [{ constructor: 42 }, "constructor"]), null);
  assert.throws(() => evaluateThemeProgram(rules, "write", [{}, "__proto__"]), /记录键无效/);
  assert.throws(() => evaluateThemeProgram(rules, "multiply", []), /运算超限/);
  assert.throws(() => evaluateThemeProgram(rules, "amplify", []), /结果超限/);
});
