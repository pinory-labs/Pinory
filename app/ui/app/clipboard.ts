import { currentInterfaceText } from "./interface-messages.ts";
/** Clipboard API may exist but reject on remote origins or embedded browsers. */
export async function writeClipboardText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch { /* Try selection-based copying while the click has user activation. */ }
  const active = document.activeElement as HTMLElement | null;
  const selection = window.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
  const control = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active : null;
  const start = control?.selectionStart, end = control?.selectionEnd;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;pointer-events:none";
  (active?.closest("dialog[open]") ?? document.body).appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    if (!document.execCommand("copy")) throw new Error(currentInterfaceText()("browserCopyBlocked"));
  } finally {
    textarea.remove();
    active?.focus({ preventScroll: true });
    if (control && start != null && end != null) control.setSelectionRange(start, end);
    else if (selection) { selection.removeAllRanges(); for (const range of ranges) selection.addRange(range); }
  }
}
