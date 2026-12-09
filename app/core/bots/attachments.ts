import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { InlineAttachmentBudget, inlineAttachmentMaxChars, isInlineTextAttachment, sessionImageBudget } from "../../shared/media-policy.ts";
import { projectImageMimeType } from "../../shared/session-image-reference.ts";
import type { ModelLike } from "../pi-types.ts";
import { preparePromptImageBytes, promptImageResize } from "../prompt-image-bytes.ts";
import type { TaskFile } from "./task-files.ts";

type AttachmentPlan = { nativeText: TextContent[]; images: { file: TaskFile; mime: string }[]; toolOnly: TaskFile[] };

export function botAttachmentPlan(files: readonly TaskFile[], acceptsImages: boolean): AttachmentPlan {
  const plan: AttachmentPlan = { nativeText: [], images: [], toolOnly: [] };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const budget = new InlineAttachmentBudget();
  for (const file of files) {
    const mime = acceptsImages && projectImageMimeType(file.name);
    if (mime) { plan.images.push({ file, mime }); continue; }
    if (isInlineTextAttachment(file.name) && file.content.byteLength <= inlineAttachmentMaxChars * 4) {
      let text: string | undefined;
      try { text = decoder.decode(file.content); } catch { /* Non-UTF8 files require an extension. */ }
      if (text !== undefined && !text.includes("\0")) {
        const header = `附件 ${JSON.stringify(file.name)}：\n`;
        const inline = budget.take(text, header.length);
        if (inline !== undefined) { plan.nativeText.push({ type: "text", text: header + inline }); continue; }
      }
    }
    plan.toolOnly.push(file);
  }
  return plan;
}

export async function botAttachmentContent(plan: AttachmentPlan, model: Pick<ModelLike, "inputLimits">,
  signal: AbortSignal, message: string): Promise<(TextContent | ImageContent)[]> {
  const resize = promptImageResize("auto", model);
  const requestLimit = model.inputLimits?.maxRequestBytes;
  let bytes = Math.min(sessionImageBudget, requestLimit === undefined ? sessionImageBudget
    : requestLimit - Buffer.byteLength(JSON.stringify([message, ...plan.nativeText])) - 1024);
  const maxCount = Math.min(model.inputLimits?.images?.maxPerMessage ?? 16, model.inputLimits?.images?.maxPerRequest ?? 16);
  if (plan.images.length > maxCount) throw new Error("图片数量超过 Bot 模型上限，请分次发送。");
  const blocks: (TextContent | ImageContent)[] = [...plan.nativeText];
  for (const { file, mime } of plan.images) {
    if (bytes < 256) throw new Error("图片体积超过 Bot 模型上限，请分次发送。");
    const { block } = await preparePromptImageBytes(file.content, mime, { ...resize, maxBytes: Math.min(resize.maxBytes, bytes) }, signal);
    blocks.push({ type: "text", text: `图片附件 ${JSON.stringify(file.name)}：` }, block);
    bytes -= block.data.length + 128;
  }
  return blocks;
}
