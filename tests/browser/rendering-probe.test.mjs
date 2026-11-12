import test from "node:test";
import assert from "node:assert/strict";
import { probeRendering } from "../../resources/apps/pinory-browser/lib/rendering-probe.mjs";

test("the same rendering probe works as a module and a standalone CDP expression, and releases WebGL", () => {
  let released = 0;
  const gl = { VERSION: 1, VENDOR: 2, RENDERER: 3, MAX_TEXTURE_SIZE: 4, getSupportedExtensions: () => ["one"],
    getParameter: key => ({ 1: "WebGL 2.0", 4: 16384, 5: "Reference vendor", 6: "Reference GPU" })[key],
    getExtension: name => name === "WEBGL_debug_renderer_info" ? { UNMASKED_VENDOR_WEBGL: 5, UNMASKED_RENDERER_WEBGL: 6 }
      : name === "WEBGL_lose_context" ? { loseContext() { released++; } } : null };
  const ctx = { fillRect() {}, fillText() {}, arc() {}, stroke() {} };
  const document = { createElement: () => ({ getContext: kind => kind === "2d" ? ctx : gl, toDataURL: () => "data:image/png;base64,probe" }) };
  const result = probeRendering(document);
  assert.equal(result.webgl.renderer, "Reference GPU"); assert.equal(result.canvas.probe, "pinory-canvas-v1");
  const standalone = new Function("document", `return (${probeRendering.toString()})(document)`);
  assert.deepEqual(standalone(document), result);
  assert.equal(released, 2);
});

test("unavailable or denied rendering surfaces do not prevent environment inspection", () => {
  assert.deepEqual(probeRendering(undefined), { canvas: null, webgl: null });
  assert.deepEqual(probeRendering({ createElement() { throw new Error("privacy denied"); } }), { canvas: null, webgl: null });
});
