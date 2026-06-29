export function isAbortMessage(stopReason?: string, errorMessage?: string): boolean {
  const reason = stopReason?.trim().toLowerCase();
  if (reason === "aborted" || reason === "abort" || reason === "cancelled" || reason === "canceled") return true;
  if (!errorMessage) return false;

  const normalized = errorMessage.trim().toLowerCase().replace(/[.!]+$/, "");
  return normalized === "request was aborted"
    || normalized === "request aborted"
    || normalized === "aborterror"
    || normalized === "operation was aborted"
    || normalized === "the operation was aborted"
    || normalized.startsWith("aborterror:")
    || normalized.endsWith(": request aborted")
    || normalized.endsWith(": request was aborted")
    || normalized.endsWith(": operation was aborted")
    || normalized.endsWith(": the operation was aborted");
}
