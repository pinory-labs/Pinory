import { createHash } from "node:crypto";
import { resizeImage } from "@earendil-works/pi-coding-agent";
import { projectImageReadLimit } from "../../../shared/media-policy.ts";
import { projectImageMimeType, type ImageResize, type ProjectImageSource, type SessionImageReference } from "../../../shared/session-image-reference.ts";
import type { ImageContent } from "@earendil-works/pi-ai";
import { readProjectImage } from "../../project-image-file.ts";

// The original is only read to identify a newly attached image or after the
// session has been reopened. The hot model path reuses the normalized bytes.
const maxTotalMatchBytes = 32 * 1024 * 1024;

export function imageDigest(data: Buffer | string): string {
  return createHash("sha256").update(typeof data === "string" ? Buffer.from(data, "base64") : data).digest("hex");
}

export async function matchProjectImages(cwd: string, paths: Iterable<string>, images: readonly SessionImageReference[],
  resize: ImageResize | undefined): Promise<Map<string, ProjectImageSource>> {
  const matches = new Map<string, ProjectImageSource>();
  const unmatched = new Set(images.map(imageKey));
  let remaining = maxTotalMatchBytes;
  for (const path of paths) {
    if (!unmatched.size || remaining <= 0) break;
    const mimeType = projectImageMimeType(path);
    if (!mimeType) continue;
    try {
      const bytes = await readProjectImage(cwd, path, remaining);
      remaining -= bytes.length;
      const digest = imageDigest(bytes);
      const key = imageKey({ digest, mimeType });
      if (unmatched.delete(key)) {
        matches.set(key, { path });
        continue;
      }
      if (!resize) continue;
      const prepared = await resizeImage(bytes, mimeType, resize);
      if (!prepared?.wasResized) continue;
      const preparedKey = imageKey({ digest: imageDigest(prepared.data), mimeType: prepared.mimeType });
      if (unmatched.delete(preparedKey)) matches.set(preparedKey, { path, recipe: { originalDigest: digest, resize } });
    } catch { /* Unavailable files are not references. */ }
  }
  return matches;
}

export async function loadProjectImage(cwd: string, ref: SessionImageReference, budget: number): Promise<ImageContent | undefined> {
  if (!ref.source) return;
  const { path, recipe } = ref.source;
  const mimeType = projectImageMimeType(path);
  if (!mimeType) return;
  try {
    const bytes = await readProjectImage(cwd, path, recipe ? projectImageReadLimit : Math.floor(budget / 4) * 3);
    const digest = imageDigest(bytes);
    if (!recipe) {
      if (mimeType !== ref.mimeType || digest !== ref.digest) return;
      return { type: "image", mimeType, data: bytes.toString("base64") };
    }
    if (digest !== recipe.originalDigest) return;
    const prepared = await resizeImage(bytes, mimeType, recipe.resize);
    if (prepared?.mimeType !== ref.mimeType || prepared.data.length > budget || imageDigest(prepared.data) !== ref.digest) return;
    return { type: "image", mimeType: ref.mimeType, data: prepared.data };
  } catch { /* Missing or changed files remain visible as references. */ }
}

export function imageKey(ref: Pick<SessionImageReference, "digest" | "mimeType">): string {
  return `${ref.mimeType}:${ref.digest}`;
}
