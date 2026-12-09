import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import { promptFileReferencePaths } from "../../../shared/prompt-file-references.ts";
import { isProjectImagePath, readSessionImageReference, type ImageResize, type ProjectImageSource, type SessionImageBlock, type SessionImageReference } from "../../../shared/session-image-reference.ts";
import { projectRelativePath } from "../../../../resources/extension-runtime/project-paths.mjs";
import { sessionImageBudget } from "../../../shared/media-policy.ts";
import { preparedProjectImageSource } from "../../prompt-image-input.ts";
import { imageDigest, imageKey, loadProjectImage, matchProjectImages } from "./project-image-source.ts";

type Message = { role?: unknown; content?: unknown; [key: string]: unknown };
const maxImageBytes = sessionImageBudget;
const maxImages = 32;

export default function pinoryMediaReferences(pi: ExtensionAPI): void {
  const images = new SessionImages();

  // Pi has already validated/resized both user and tool images at this point.
  // One hook handles the durable history; context projection is read-only.
  pi.on("message_end", async (event, ctx) => {
    const message = event.message as unknown as Message;
    if (!Array.isArray(message.content) || !message.content.some(isImage)) return;
    const resize = pi.getSettings().images?.autoResize === false ? undefined : ctx.model?.inputLimits?.images?.resize ?? {};
    const content = await images.record(ctx.cwd, message, resize);
    return { message: { ...event.message, content } as typeof event.message };
  });
  pi.on("context", async (event, ctx) => {
    const messages = await images.forRequest(ctx.cwd, event.messages, ctx.model?.input.includes("image") ?? true);
    if (messages !== event.messages) return { messages: messages as typeof event.messages };
  });
  pi.on("session_shutdown", () => images.clear());
}

/** Bounded model input owned by the running Pi session. No temporary files. */
export class SessionImages {
  private available = new Map<string, ImageContent>();
  private unavailable = new Set<string>();
  private bytes = 0;

  async record(cwd: string, message: Message, resize?: ImageResize): Promise<unknown[]> {
    const content = Array.isArray(message.content) ? message.content : [];
    const refs = new Map<ImageContent, SessionImageBlock["pinoryImage"]>();
    for (const block of content) {
      if (isImage(block)) refs.set(block, { mimeType: block.mimeType, digest: imageDigest(block.data), encodedBytes: block.data.length });
    }
    if (!refs.size) return content;
    const paths = sourcePaths(cwd, message, content);
    const known = new Map<string, ProjectImageSource>();
    if (message.role === "user") {
      for (const [block, ref] of refs) {
        const key = imageKey(ref), source = preparedProjectImageSource(block, key);
        if (source && paths.includes(source.path)) known.set(key, source);
      }
    }
    const unmatched = [...refs.values()].filter(ref => !known.has(imageKey(ref)));
    const matches = paths.length && unmatched.length ? await matchProjectImages(cwd, paths, unmatched, resize) : new Map();
    return content.map(block => {
      if (!isImage(block)) return block;
      const ref = refs.get(block)!;
      const key = imageKey(ref);
      this.remember(key, block);
      const source = known.get(key) ?? matches.get(key);
      return {
        type: "text",
        text: source ? "[图片见原文件]" : "[临时图片未保存为文件]",
        pinoryImage: { ...ref, ...(source ? { source } : {}) }
      } satisfies SessionImageBlock;
    });
  }

  async forRequest(cwd: string, messages: unknown[], vision: boolean): Promise<unknown[]> {
    const marked = new Map<number, Map<number, SessionImageReference>>();
    const recent = new Map<string, SessionImageReference>();
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (!isRecord(message) || !Array.isArray(message.content)) continue;
      for (let j = message.content.length - 1; j >= 0; j--) {
        const ref = readSessionImageReference(message.content[j]);
        if (!ref) continue;
        let blocks = marked.get(i);
        if (!blocks) marked.set(i, blocks = new Map());
        blocks.set(j, ref);
        if (!vision) continue;
        const key = imageKey(ref);
        const previous = recent.get(key);
        if ((previous && !previous.source && ref.source) || (!previous && recent.size < maxImages)) recent.set(key, ref);
      }
    }
    if (vision) {
      // Newest images get first use of the budget. Don't stat missing files every turn.
      const retained = new Map<string, ImageContent>(), unavailable = new Set<string>();
      let bytes = 0;
      for (const [key, ref] of recent) {
        const remaining = maxImageBytes - bytes;
        if (remaining <= 0) break;
        if (ref.encodedBytes > remaining) continue;
        let image = this.available.get(key);
        if (!image && ref.source) {
          const miss = `${key}\0${ref.source.path}`;
          if (!this.unavailable.has(miss)) image = await loadProjectImage(cwd, ref, remaining);
          if (!image) unavailable.add(miss);
        }
        if (image && image.data.length <= remaining) {
          retained.set(key, image);
          bytes += image.data.length;
        }
      }
      this.available = retained;
      this.unavailable = unavailable;
      this.bytes = bytes;
    }
    if (!marked.size) return messages;
    const projected = messages.slice();
    const sent = new Set<string>();
    for (let i = 0; i < messages.length; i++) {
      const blocks = marked.get(i);
      if (!blocks) continue;
      const message = messages[i] as Message & { content: unknown[] };
      const emitted = new Set<string>();
      const content = message.content.flatMap((block, j) => {
        const ref = blocks.get(j);
        if (!ref) return [block];
        const key = imageKey(ref);
        if (emitted.has(key)) return [];
        emitted.add(key);
        const image = vision ? this.available.get(key) : undefined;
        // Leave the first occurrence in place so reading the same file again
        // neither moves the earlier prompt prefix nor sends a second copy.
        if (image && !sent.has(key)) {
          sent.add(key);
          return [image];
        }
        if (ref.source && message.role !== "user") return [{ type: "text", text: `图片文件：${ref.source.path}` }];
        if (image || ref.source || !vision) return [];
        return [{ type: "text", text: "[临时图片已不可用]" }];
      });
      projected[i] = { ...message, content: content.length ? content : [{ type: "text", text: "[图片未发送]" }] };
    }
    return projected;
  }

  clear(): void {
    this.available.clear();
    this.unavailable.clear();
    this.bytes = 0;
  }

  private remember(key: string, block: ImageContent): void {
    if (block.data.length > maxImageBytes) return;
    const previous = this.available.get(key);
    if (previous) this.bytes -= previous.data.length;
    this.available.delete(key);
    this.available.set(key, block);
    this.bytes += block.data.length;
    while (this.available.size > maxImages || this.bytes > maxImageBytes) {
      const oldest = this.available.keys().next().value!;
      this.bytes -= this.available.get(oldest)!.data.length;
      this.available.delete(oldest);
    }
  }
}

function sourcePaths(cwd: string, message: Message, content: readonly unknown[]): string[] {
  if (message.role === "toolResult" && message.toolName === "read" && isRecord(message.details)) {
    const file = message.details.file;
    if (isRecord(file) && file.scope === "project" && typeof file.path === "string" && isProjectImagePath(file.path)) return [file.path];
  }
  if (message.role !== "user") return [];
  const text = content.map(block => isRecord(block) && block.type === "text" && typeof block.text === "string" ? block.text : "").join("\n");
  const paths = promptFileReferencePaths(text).map(path => {
    const normalized = path.replaceAll("\\", "/").replace(/^\.\/+/, "");
    return isProjectImagePath(normalized) ? normalized : projectRelativePath(cwd, path) ?? "";
  });
  return [...new Set(paths.filter(isProjectImagePath))].slice(0, maxImages);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isImage(value: unknown): value is ImageContent {
  return isRecord(value) && value.type === "image" && typeof value.data === "string" && typeof value.mimeType === "string";
}
