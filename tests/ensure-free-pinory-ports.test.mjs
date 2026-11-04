import assert from "node:assert/strict";
import test from "node:test";
import { findBusyPinoryPorts } from "../scripts/ensure-free-pinory-ports.mjs";

test("startup checks the Vite port and configured backend port once each", async () => {
  const checked = [];
  const busy = await findBusyPinoryPorts({ PINORY_PORT: "30443" }, async port => {
    checked.push(port);
    return port !== 30443;
  });
  assert.deepEqual(checked, [30142, 30443]);
  assert.deepEqual(busy, [30443]);
});

test("an invalid backend port uses the default without duplicating the Vite check", async () => {
  const checked = [];
  const busy = await findBusyPinoryPorts({ PINORY_PORT: "invalid" }, async port => {
    checked.push(port);
    return true;
  });
  assert.deepEqual(checked, [30142, 30143]);
  assert.deepEqual(busy, []);
});

test("malformed backend ports do not accept a numeric prefix", async () => {
  const checked = [];
  await findBusyPinoryPorts({ PINORY_PORT: "30443oops" }, async port => { checked.push(port); return true; });
  assert.deepEqual(checked, [30142, 30143]);
});

test("startup avoids process cleanup when both ports are already free", async () => {
  const { ensureFreePinoryPorts } = await import("../scripts/ensure-free-pinory-ports.mjs");
  let cleanupCalls = 0;
  await ensureFreePinoryPorts(".", {}, { listen: async () => true, cleanup: () => { cleanupCalls++; throw new Error("unexpected cleanup"); } });
  assert.equal(cleanupCalls, 0);
});

test("startup verifies configured ports again after process cleanup", async () => {
  const { ensureFreePinoryPorts } = await import("../scripts/ensure-free-pinory-ports.mjs");
  const checked = [];
  const listen = async port => {
    checked.push(port);
    return port !== 30443;
  };
  await assert.rejects(ensureFreePinoryPorts(".", { PINORY_PORT: "30443" }, {
    listen, cleanup: () => ({ status: 0, stdout: "", stderr: "" })
  }), /remain in use after cleanup: 30443/);
  assert.deepEqual(checked, [30142, 30443, 30142, 30443]);
});
