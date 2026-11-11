import { calculate, calculateInput } from "./business.mjs";
import { history } from "./history.mjs";
import { queueCalculation, queueInput } from "./background.mjs";
import { randomUUID } from "node:crypto";

// UI business requests are independent of the MCP connection.
export async function handleHttp({ context }) {
  const { request, response } = context;
  if (request.method !== "POST") { response.writeHead(405, { allow: "POST" }).end(); return; }
  let input;
  try {
    const chunks = []; let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 65_536) { response.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const { action = "calculate", ...values } = input;
    input = { action, values: action === "read" ? {} : action === "queue" ? queueInput.parse(values) : calculateInput.parse(values) };
    if (!["calculate", "read", "queue"].includes(action)) throw Error("Unknown action");
  } catch {
    response.writeHead(400, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ error: "请输入有效的数量和单价。" }));
    return;
  }
  try {
    const result = input.action === "read" ? await history(context)
      : input.action === "queue" ? await queueCalculation(context, input.values) : await calculate(context, input.values);
    response.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ result }));
  } catch (error) {
    // Do not expose command stderr or server paths to the browser.
    const correlationId = randomUUID();
    console.error("[polyglot] business request failed", { correlationId, action: input.action, error });
    response.writeHead(502, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ error: `计算失败，请检查业务后端是否可用。诊断编号：${correlationId}`, reasonCode: "BUSINESS_BACKEND_FAILED", correlationId }));
  }
}
