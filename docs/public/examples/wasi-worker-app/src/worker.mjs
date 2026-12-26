import { File, OpenFile, WASI } from "@bjorn3/browser_wasi_shim";

let engine;
const fds = [];
self.onmessage = async ({ data }) => {
  try {
    if (data.type === "init") {
      const wasi = new WASI([], [], fds);
      let module;
      try { module = await WebAssembly.compile(data.bytes); }
      catch (error) { throw new Error(`WASM compile: ${error.message}`); }
      let instance;
      try {
        instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi.wasiImport });
        wasi.initialize(instance);
      } catch (error) { throw new Error(`WASI initialize: ${error.message}`); }
      engine = instance.exports;
      self.postMessage({ ready: true });
      return;
    }
    if (!engine || data.type !== "uppercase") throw new Error("Worker is not ready");
    const output = new File(new Uint8Array(data.bytes.length));
    fds[0] = new OpenFile(new File(data.bytes));
    fds[1] = new OpenFile(output);
    const errno = engine.uppercase();
    if (errno !== 0) throw new Error(`WASI file operation failed (${errno})`);
    const bytes = output.data;
    self.postMessage({ bytes }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({ error: String(error.message ?? error) });
  } finally {
    fds.length = 0;
  }
};
