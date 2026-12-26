import type { Attachment, CapabilityItem } from "./types";

export type ComposerDraftSnapshot = {
  text: string;
  attachments: Attachment[];
  // Undefined is an ordinary draft; null is an edit at the root of the tree.
  editTargetId?: string | null;
  capabilities: CapabilityItem[];
};

export function cloneComposerDraft(snapshot: ComposerDraftSnapshot): ComposerDraftSnapshot {
  return {
    text: snapshot.text,
    attachments: snapshot.attachments.map((attachment) => ({ ...attachment })),
    editTargetId: snapshot.editTargetId,
    capabilities: snapshot.capabilities.map((capability) => ({ ...capability, toolSets: [...capability.toolSets] })),
  };
}

export function hasComposerDraft(snapshot: ComposerDraftSnapshot): boolean {
  return Boolean(snapshot.text.trim() || snapshot.attachments.length || snapshot.capabilities.length);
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
  const capabilities = rejected.capabilities.map((capability) => ({ ...capability, toolSets: [...capability.toolSets] }));
  const capabilityIds = new Set(capabilities.map((capability) => capability.id));
  for (const capability of current.capabilities) {
    if (capabilityIds.has(capability.id)) continue;
    capabilities.push({ ...capability, toolSets: [...capability.toolSets] });
  }
  return {
    text,
    attachments,
    editTargetId: current.editTargetId !== undefined ? current.editTargetId : rejected.editTargetId,
    capabilities,
  };
}
