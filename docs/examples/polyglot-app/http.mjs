import { calculate, calculateInput } from "./business.mjs";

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
    input = calculateInput.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    response.writeHead(400, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ error: "请输入有效的数量和单价。" }));
    return;
  }
  try {
    const result = await calculate(context, input);
    response.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ result }));
  } catch {
    // Do not expose command stderr or server paths to the browser.
    response.writeHead(502, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ error: "计算失败，请检查业务后端是否可用。" }));
  }
}
