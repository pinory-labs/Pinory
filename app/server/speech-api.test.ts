import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { handleSpeechApi } from "./speech-api.ts";
import { HttpError, sendJson } from "./http.ts";

async function withSpeechApi(run: (origin: string, server: Server) => Promise<void>, services?: Parameters<typeof handleSpeechApi>[0]["services"]) {
  const server = createHttpServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const handled = await handleSpeechApi({
        request, response, url,
        findProject: id => id === "project-1" ? { id, path: "F:\\PinoryTestProject" } : undefined,
        services
      });
      if (!handled) sendJson(response, 404, { error: "Not found" });
    } catch (error) {
      sendJson(response, error instanceof HttpError ? error.statusCode : 500,
        { error: error instanceof Error ? error.message : String(error) });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  try { await run(`http://127.0.0.1:${address.port}`, server); }
  finally {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
}

test("speech transcription validates requests, passes transient audio to STT, and removes the temporary file", async () => {
  let temporaryPath = "";
  await withSpeechApi(async origin => {
    const response = await fetch(`${origin}/api/speech/transcribe?projectId=project-1`, {
      method: "POST", headers: { "Content-Type": "audio/webm;codecs=opus" }, body: new Uint8Array([1, 2, 3, 4])
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { text: "turn right at the next street" });
    assert.ok(temporaryPath);
    assert.throws(() => readFileSync(temporaryPath), /ENOENT/);

    const missingProject = await fetch(`${origin}/api/speech/transcribe`, {
      method: "POST", headers: { "Content-Type": "audio/webm" }, body: new Uint8Array([1])
    });
    assert.equal(missingProject.status, 400);

    const unsupported = await fetch(`${origin}/api/speech/transcribe?projectId=project-1`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: new Uint8Array([1])
    });
    assert.equal(unsupported.status, 415);
  }, {
    transcribe: async (_projectPath, audioPath, options) => {
      temporaryPath = audioPath;
      assert.deepEqual([...readFileSync(audioPath)], [1, 2, 3, 4]);
      assert.equal(options.language, "");
      assert.equal(options.prompt, "");
      assert.equal(options.signal.aborted, false);
      return "  turn right at the next street  ";
    }
  });
});

test("speech API discards its temporary recording when the upstream transcriber fails", async () => {
  let temporaryPath = "";
  await withSpeechApi(async origin => {
    const response = await fetch(`${origin}/api/speech/transcribe?projectId=project-1`, {
      method: "POST", headers: { "Content-Type": "audio/mp4" }, body: new Uint8Array([9, 8, 7])
    });
    assert.equal(response.status, 500);
    assert.match((await response.json() as { error: string }).error, /upstream unavailable/);
    assert.throws(() => readFileSync(temporaryPath), /ENOENT/);
  }, {
    transcribe: async (_projectPath, audioPath) => {
      temporaryPath = audioPath;
      throw new Error("upstream unavailable");
    }
  });
});

test("speech synthesis returns binary audio without storing a project attachment and validates text length", async () => {
  let spoken = "";
  await withSpeechApi(async origin => {
    const response = await fetch(`${origin}/api/speech/synthesize`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "project-1", text: "Hello, Pinory" })
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "audio/mpeg");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [7, 8, 9]);
    assert.equal(spoken, "Hello, Pinory");

    const tooLong = await fetch(`${origin}/api/speech/synthesize`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "project-1", text: "x".repeat(10_001) })
    });
    assert.equal(tooLong.status, 413);
  }, {
    synthesize: async (_projectPath, text) => {
      spoken = text;
      return { bytes: Buffer.from([7, 8, 9]), mimeType: "audio/mpeg" };
    }
  });
});
