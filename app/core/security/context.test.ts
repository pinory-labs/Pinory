import assert from "node:assert/strict";
import test from "node:test";
import { captureSecurityContext, currentSecurityContext, withSecurityContext } from "./context.ts";
import { currentRequestIdentity, withRequestIdentity, type RequestIdentity } from "../request-identity.ts";

const identity = (ownerSessionId: string): RequestIdentity => ({
  instanceId: "instance", userId: "owner", username: "owner", provider: "local-owner", ownerSessionId
});

test("reused Workers restore the authenticated identity of each call, including concurrent calls", async () => {
  const first = withRequestIdentity(identity("first"), () => captureSecurityContext({ projectDir: "/project" }));
  const second = withRequestIdentity(identity("second"), () => captureSecurityContext({ projectDir: "/project" }));
  await withRequestIdentity(identity("worker-startup"), async () => {
    const seen = await Promise.all([first, second].map(context => withSecurityContext(context, async () => {
      await new Promise<void>(done => setImmediate(done));
      assert.equal(currentSecurityContext()?.requestIdentity?.ownerSessionId, context.requestIdentity?.ownerSessionId);
      return currentRequestIdentity()?.ownerSessionId;
    })));
    assert.deepEqual(seen, ["first", "second"]);
    assert.equal(currentRequestIdentity()?.ownerSessionId, "worker-startup");
  });
  assert.equal(currentRequestIdentity(), undefined);
});

test("host scheduler identities do not inherit a browser session", () => {
  withRequestIdentity(identity("browser"), () => {
    const { ownerSessionId: _, ...owner } = identity("unused");
    withSecurityContext({ projectDir: "/project", requestIdentity: owner }, () => {
      assert.equal(currentRequestIdentity()?.ownerSessionId, undefined);
      assert.equal(currentRequestIdentity()?.userId, "owner");
    });
  });
});
