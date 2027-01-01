import { readNote, saveNote, notifyNoteChanged } from "./note-store.mjs";

// Plain UI data never imports the MCP server or waits for an Agent connection.
export async function handleHttp({ context }) {
  const { request, response } = context;
  try {
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    const chunks = []; let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 1024 * 1024) throw new Error("Request exceeds limit");
      chunks.push(chunk);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8")), action = input.action;
    let result;
    if (action === "read") result = readNote(context);
    else if (action === "save") { result = saveNote(context, input); await notifyNoteChanged(context); }
    else throw new Error("Unknown note action");
    response.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ result }));
  } catch (error) { response.writeHead(error.code === "NOTE_CONFLICT" ? 409 : 400, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: error.message })); }
}
