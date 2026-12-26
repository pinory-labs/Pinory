/** Fetch reports decoded bytes, which only match Content-Length for identity encoding. */
export function responseByteLength(headers: Headers): number | undefined {
  const encoding = headers.get("content-encoding")?.trim().toLowerCase();
  if (encoding && encoding !== "identity") return;
  const length = Number(headers.get("content-length"));
  if (Number.isSafeInteger(length) && length > 0) return length;
}
