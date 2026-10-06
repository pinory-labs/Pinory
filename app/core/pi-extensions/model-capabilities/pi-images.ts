import { createHash } from "node:crypto";
import { createProvider, type ImageModel, type ImageApi } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { GeneratedAsset, ImageRequestOptions, ResolvedCapabilityModel } from "./index.ts";

type Registry = ExtensionContext["modelRegistry"];
type Dispatch = (resolved: ResolvedCapabilityModel, options: ImageRequestOptions) => Promise<GeneratedAsset>;
type Operation = { options: ImageRequestOptions; error?: unknown; metadata?: Omit<GeneratedAsset, "bytes" | "additionalAssets">[] };
const hostOperation = Symbol("pinory-image-operation");
const imageApi = "pinory-images";

export function registerPiImageModel(registry: Registry, config: { key: string; id: string; name: string; baseUrl: string; reference: boolean }, resolve: () => ResolvedCapabilityModel, dispatch: Dispatch): ImageModel<ImageApi> {
  const provider = `pinory-images-${createHash("sha256").update(config.key).digest("hex").slice(0, 16)}`;
  const model: ImageModel<ImageApi> = {
    type: "image", provider, id: config.id, name: config.name, api: imageApi, baseUrl: config.baseUrl,
    input: config.reference ? ["text", "image"] : ["text"], output: ["image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  };
  registry.registerProvider(createProvider({
    id: provider, models: [model], auth: { apiKey: {
      name: "Pinory image connection", check: async () => ({ type: "api_key" }),
      resolve: async () => { const value = resolve(); return { auth: { apiKey: value.apiKey, baseUrl: value.baseUrl } }; }
    } },
    images: { [imageApi]: { async generateImages(_model, context, options) {
      const operation = options?.metadata?.["pinoryOperation"] as Operation | undefined;
      if (!operation || options?.metadata?.["authorization"] !== hostOperation) throw new Error("Use the governed image_generate tool");
      try {
        const resolved = resolve();
        const asset = await dispatch({ ...resolved, apiKey: options?.apiKey ?? resolved.apiKey }, {
          ...operation.options, prompt: context.input.filter(block => block.type === "text").map(block => block.text).join("\n"), signal: options?.signal
        });
        const assets = [asset, ...(asset.additionalAssets ?? [])];
        operation.metadata = assets.map(({ bytes: _bytes, additionalAssets: _additional, ...metadata }) => metadata);
        return { api: imageApi, provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
          output: assets.map(item => ({ type: "image", data: item.bytes.toString("base64"), mimeType: item.mimeType })) };
      } catch (error) { operation.error = error; throw error; }
    } } }
  }));
  return registry.findOfType("image", provider, config.id) ?? model;
}

export async function requestPiImage(registry: Registry, resolved: ResolvedCapabilityModel, options: ImageRequestOptions, dispatch: Dispatch): Promise<GeneratedAsset> {
  const model = registerPiImageModel(registry, {
    key: resolved.key, id: resolved.model.id, name: resolved.model.name, baseUrl: resolved.baseUrl, reference: resolved.model.input.includes("image")
  }, () => resolved, dispatch);
  const operation: Operation = { options };
  const result = await registry.generateImages(model, { input: [
    { type: "text", text: options.prompt },
    ...options.inputImages.flatMap(image => typeof image !== "string" && image.bytes
      ? [{ type: "image" as const, data: image.bytes.toString("base64"), mimeType: image.mimeType || "image/png" }] : [])
  ] }, { signal: options.signal, metadata: { authorization: hostOperation, pinoryOperation: operation } });
  if (operation.error) throw operation.error;
  if (result.stopReason !== "stop") throw new Error(result.errorMessage || "Pi image generation failed");
  const assets = result.output.filter(block => block.type === "image").map((block, index) => ({
    ...operation.metadata?.[index], bytes: Buffer.from(block.data, "base64"), mimeType: block.mimeType,
    extension: operation.metadata?.[index]?.extension || "png"
  }));
  if (!assets.length) throw new Error("Pi image provider returned no images");
  return { ...assets[0]!, ...(assets.length > 1 ? { additionalAssets: assets.slice(1) } : {}) };
}
