/** Self-contained so client inspection and CDP diagnostics run the same probe. */
export function probeRendering(document) {
  let canvas = null, webgl = null, gl;
  try {
    const element = document.createElement("canvas"); element.width = 320; element.height = 80;
    const ctx = element.getContext("2d");
    ctx.textBaseline = "top"; ctx.font = "18px Arial"; ctx.fillStyle = "#f60"; ctx.fillRect(12, 8, 180, 42);
    ctx.fillStyle = "#069"; ctx.fillText("Pi identity baseline 012345", 16, 14);
    ctx.strokeStyle = "rgba(30, 80, 170, .7)"; ctx.arc(245, 38, 24, 0, Math.PI * 2); ctx.stroke();
    const data = element.toDataURL();
    let hash = 2166136261;
    for (let index = 0; index < data.length; index++) hash = Math.imul(hash ^ data.charCodeAt(index), 16777619);
    canvas = { probe: "pinory-canvas-v1", hash: (hash >>> 0).toString(16).padStart(8, "0"), length: data.length };
  } catch { /* Browser privacy settings may deny or alter readback. */ }
  try {
    const element = document.createElement("canvas");
    gl = element.getContext("webgl2") || element.getContext("webgl");
    if (gl) {
      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      webgl = { version: gl.getParameter(gl.VERSION),
        vendor: gl.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
        renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
        extensionCount: gl.getSupportedExtensions()?.length || 0, maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) };
    }
  } catch { /* Missing graphics support must not prevent environment inspection. */ }
  finally { try { gl?.getExtension("WEBGL_lose_context")?.loseContext(); } catch {} }
  return { canvas, webgl };
}
