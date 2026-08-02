import type { Attachment, CapabilityItem } from "./types";

export type ComposerDraftSnapshot = {
  text: string;
  attachments: Attachment[];
  editTargetId: string | null;
  capability: CapabilityItem | null;
};

export function cloneComposerDraft(snapshot: ComposerDraftSnapshot): ComposerDraftSnapshot {
  return {
    text: snapshot.text,
    attachments: snapshot.attachments.map((attachment) => ({ ...attachment })),
    editTargetId: snapshot.editTargetId,
    capability: snapshot.capability ? { ...snapshot.capability, toolSets: [...snapshot.capability.toolSets] } : null
  };
}

export function hasComposerDraft(snapshot: ComposerDraftSnapshot): boolean {
  return snapshot.text.trim().length > 0 || snapshot.attachments.length > 0 || snapshot.capability !== null;
}

export function mergeRejectedComposerDraft(
  rejected: ComposerDraftSnapshot,
  current: ComposerDraftSnapshot
): ComposerDraftSnapshot {
  const rejectedText = rejected.text.trimEnd();
  const currentText = current.text.trim();
  const text = !currentText || currentText === rejectedText.trim()
    ? rejected.text
    : `${rejectedText}${rejectedText ? "\n\n" : ""}${current.text}`;
  const attachments = rejected.attachments.map((attachment) => ({ ...attachment }));
  const attachmentIds = new Set(attachments.map((attachment) => attachment.id));
  for (const attachment of current.attachments) {
    if (attachmentIds.has(attachment.id)) continue;
    attachments.push({ ...attachment });
  }
  return {
    text,
    attachments,
    editTargetId: current.editTargetId ?? rejected.editTargetId,
    capability: current.capability ?? rejected.capability
  };
}
