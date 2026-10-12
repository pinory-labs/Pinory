/** Byte estimates only; host image processing policy stays in app/shared. */
export function estimateBase64DecodedBytes(base64: string): number {
  let effectiveLength = 0;
  for (let index = 0; index < base64.length; index += 1) {
    if (base64.charCodeAt(index) <= 0x20) continue;
    effectiveLength += 1;
  }
  if (effectiveLength === 0) return 0;

  let padding = 0;
  let end = base64.length - 1;
  while (end >= 0 && base64.charCodeAt(end) <= 0x20) end -= 1;
  if (end >= 0 && base64.charCodeAt(end) === 0x3d) {
    padding += 1;
    end -= 1;
    while (end >= 0 && base64.charCodeAt(end) <= 0x20) end -= 1;
    if (end >= 0 && base64.charCodeAt(end) === 0x3d) padding += 1;
  }

  return Math.max(0, Math.floor((effectiveLength * 3) / 4) - padding);
}

export function estimateDataUrlDecodedBytes(value: string): number {
  const match = value.match(/^data:[^,]*,(.*)$/s);
  if (!match) return utf8ByteLength(value);
  const payload = match[1] ?? "";
  if (/^data:[^,]*;base64,/i.test(value)) return estimateBase64DecodedBytes(payload);
  try {
    return utf8ByteLength(decodeURIComponent(payload));
  } catch {
    return utf8ByteLength(payload);
  }
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
