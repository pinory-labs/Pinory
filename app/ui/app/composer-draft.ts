import type { Attachment, CapabilityItem } from "./types";

export type ComposerDraftSnapshot = {
  text: string;
  attachments: Attachment[];
  editTargetId: string | null;
  capabilities: CapabilityItem[];
  collaboration?: import("../../shared/collaboration").CollaborationSelection;
};

export function cloneComposerDraft(snapshot: ComposerDraftSnapshot): ComposerDraftSnapshot {
  return {
    text: snapshot.text,
    attachments: snapshot.attachments.map((attachment) => ({ ...attachment })),
    editTargetId: snapshot.editTargetId,
    capabilities: snapshot.capabilities.map((capability) => ({ ...capability, toolSets: [...capability.toolSets] })),
    ...(snapshot.collaboration ? { collaboration: {projects:snapshot.collaboration.projects.map(p=>({...p}))} } : {})
  };
}

export function hasComposerDraft(snapshot: ComposerDraftSnapshot): boolean {
  return snapshot.text.trim().length > 0 || snapshot.attachments.length > 0 || snapshot.capabilities.length > 0 || Boolean(snapshot.collaboration);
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
    editTargetId: current.editTargetId ?? rejected.editTargetId,
    capabilities,
    ...(current.collaboration || rejected.collaboration ? {collaboration:cloneComposerDraft({...current,collaboration:current.collaboration??rejected.collaboration}).collaboration!} : {})
  };
}
