export async function readAttachmentUploadError(response: Response): Promise<string> {
  const data = await response.json().catch(() => null) as { error?: string } | null;
  return data?.error?.trim() || (response.status === 413 ? "单文件超过上传上限" : `HTTP ${response.status}`);
}

export function hasDraggedFiles(event: DragEvent): boolean {
  const transfer = event.dataTransfer;
  if (!transfer) return false;
  return Array.from(transfer.types).some((type) => type.toLowerCase() === "files") || transfer.files.length > 0;
}

export function openAttachmentPicker(input: HTMLInputElement | null | undefined, accept = "") {
  if (!input) return;
  input.accept = accept;
  input.value = "";
  input.click();
}
