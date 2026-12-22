import { currentInterfaceText } from "./interface-messages.ts";

/** A composer owns a serial queue. A new view never waits for the old view's file reads. */
export class ComposerUploadQueue {
  private controller = new AbortController();
  private tail = Promise.resolve();
  private pending = 0;
  private readonly changed: (count: number) => void;

  constructor(changed: (count: number) => void) { this.changed = changed; }

  enqueue(count: number, process: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const { signal } = this.controller;
    this.pending += count;
    this.changed(this.pending);
    const batch = this.tail.then(() => {
      if (!signal.aborted) return process(signal);
    }).finally(() => {
      if (signal.aborted) return;
      this.pending -= count;
      this.changed(this.pending);
    });
    this.tail = batch.catch(() => undefined);
    return batch;
  }

  reset = () => {
    if (!this.pending) return;
    this.controller.abort();
    this.controller = new AbortController();
    this.tail = Promise.resolve();
    this.pending = 0;
    this.changed(0);
  };
}

export async function readAttachmentUploadError(response: Response): Promise<string> {
  const data = await response.json().catch(() => null) as { error?: string } | null;
  return data?.error?.trim() || (response.status === 413 ? currentInterfaceText()("uploadSizeExceeded") : `HTTP ${response.status}`);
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
