export type PreparedAttachmentUpload = {
  name: string;
  mimeType: string;
  content: Blob;
};

export async function uploadPreparedAttachment(endpoint: string, prepared: PreparedAttachmentUpload, projectId: string, signal?: AbortSignal): Promise<Response> {
  const params = new URLSearchParams({ projectId, name: prepared.name, mimeType: prepared.mimeType });
  const separator = endpoint.includes("?") ? "&" : "?";
  return fetch(`${endpoint}${separator}${params}`, {
    method: "POST", signal,
    // The body is always a file, including when its contents happen to be JSON.
    headers: { "Content-Type": "application/octet-stream" },
    body: prepared.content
  });
}
