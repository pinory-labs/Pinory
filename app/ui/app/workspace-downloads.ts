

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The browser may resolve the blob after the click handler returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function readDownloadFileName(disposition: string | null): string {
  if (!disposition) return `pi-session-${Date.now()}.html`;

  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }

  const asciiMatch = /filename="([^"]+)"/i.exec(disposition);
  return asciiMatch?.[1] || `pi-session-${Date.now()}.html`;
}
