/** A document renderer is an optional read-only surface, independent of the main App. */
export type PreviewPlacement = "auxiliary" | "workspace";
export type DocumentPreviewDeclaration<Icon extends string = string> = { entry: string; placement: PreviewPlacement; fileTypes?: string[]; icon?: Icon };
export type PreviewContext = {
  url: string; name: string; mimeType: string; size: number; locale: string; active: boolean;
  fragment?: string; line?: number;
};
export const previewContextMessage = "pinory/document-preview";
/** A renderer may suggest its initial surface once. It cannot move another
 * view or override an explicit caller placement or subsequent user choice. */
export function suggestPreviewPlacement(placement:PreviewPlacement) {
  window.parent.postMessage({type:"pinory/document-preview-placement",placement},"*");
}
export function onDocumentPreview(callback: (context: PreviewContext) => void): () => void {
  const listener = (event: MessageEvent) => {
    if (event.source === window.parent && event.data?.type === previewContextMessage) callback(event.data.context);
  };
  window.addEventListener("message", listener);
  window.parent.postMessage({ type: "pinory/document-preview-ready" }, "*");
  return () => window.removeEventListener("message", listener);
}
