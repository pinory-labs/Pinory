import test from "node:test";
import assert from "node:assert/strict";
import { compileAnchorFormula, prepareLocator } from "../../resources/extensions/pinory-browser/lib/anchor-formula.mjs";

test("Anchor formulas compile every supported relationship method", () => {
  const methods = [
    "closest('.row')", "parent('.row')", "parents('.table')", "find('.label')",
    "children('.field')", "next('.field')", "prev('.field')", "siblings('.field')",
    "filter('.field')", "has('.label')", "not('.disabled')", "eq(-1)", "first()", "last()"
  ];
  assert.deepEqual(
    compileAnchorFormula(`$(this).${methods.join(".")}`).map((operation) => operation.name),
    methods.map((method) => method.slice(0, method.indexOf("(")))
  );
});

test("Anchor parameter replacement preserves quotes, backslashes, and line boundaries", () => {
  const value = `Women's \"A\" \\ Limited\nsecond line`;
  const locator = prepareLocator({
    version: 1,
    candidates: [{
      strategy: "anchor",
      main: { selector: { strategy: "selector", value: "input.amount" } },
      anchors: [{
        name: "label",
        formula: "$(this).closest('.row').find(\"*:contains('{label}')\")",
        params: { label: value }
      }]
    }]
  });
  const predicate = locator.candidates[0].anchors[0].operations[1].selector.groups[0].predicates[0];
  assert.equal(predicate.kind, "contains");
  assert.equal(predicate.value, "Women's \"A\" \\ Limited second line");
});

test("Anchor formulas reject traversal that does not start at the main candidate", () => {
  assert.throws(() => compileAnchorFormula("$('.row').find('.amount')"), /must start with \$\(this\)/);
});
