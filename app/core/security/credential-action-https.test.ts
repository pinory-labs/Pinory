import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";
import { credentialActionDefinition } from "../../shared/credential-actions.ts";
import { createHttpsCredentialAction } from "./credential-action-https.ts";

test("protected HTTPS action only sends its token to its pinned destination and only returns approved constants", async () => {
  const token = "fake-private-token";
  const definition = credentialActionDefinition.parse({ name: "service-status", url: "https://example.com/api/status",
    publicResult: { field: "status", values: ["ok", token] } });
  let checked = false, lookup = [{ address: "8.8.8.8", family: 4 }], requested = 0;
  let response = { statusCode: 200, body: JSON.stringify({ status: "ok", accessToken: token }) };
  const run = createHttpsCredentialAction({
    lookup: async hostname => { assert.equal(hostname, "example.com"); return lookup; },
    request(url, options, onResponse) {
      requested++;
      assert.ok(checked);
      assert.equal(url.href, definition.url);
      assert.equal(options.method, "GET");
      assert.deepEqual(options.headers, { authorization: `Bearer ${token}`, accept: "application/json", "accept-encoding": "identity" });
      options.lookup?.("example.com", {}, (error, address, family) => {
        assert.ifError(error);
        assert.equal(address, "8.8.8.8");
        assert.equal(family, 4);
      });
      return Object.assign(new EventEmitter(), {
        end() {
          onResponse(Object.assign(Readable.from([Buffer.from(response.body)]),
            { statusCode: response.statusCode, headers: { location: "https://elsewhere.test" } }) as unknown as IncomingMessage);
        },
      }) as unknown as ClientRequest;
    },
  });
  const invoke = () => run(definition, token, () => { checked = true; }, new AbortController().signal);
  assert.deepEqual(await invoke(), { status: "completed", result: "ok" });
  response.body = JSON.stringify({ status: token });
  assert.deepEqual(await invoke(), { status: "unavailable" });
  response.body = " ".repeat(65 * 1024);
  assert.deepEqual(await invoke(), { status: "unavailable" });
  response.statusCode = 302;
  assert.deepEqual(await invoke(), { status: "unavailable" });
  assert.equal(requested, 4, "redirect never causes another request");
  for (const address of [{ address: "127.0.0.1", family: 4 }, { address: "169.254.169.254", family: 4 },
    { address: "::ffff:127.0.0.1", family: 6 }, { address: "fd00::1", family: 6 }]) {
    lookup = [{ address: "8.8.8.8", family: 4 }, address];
    assert.deepEqual(await invoke(), { status: "unavailable" });
  }
  assert.equal(requested, 4, "mixed DNS answers never get a connection");
});
