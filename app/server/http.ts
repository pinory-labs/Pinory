/** Server and extensions share one runtime-safe HTTP implementation. */
export * from "../../resources/extension-runtime/http.ts";

// An 8 MiB session file can expand when encoded as a JSON string.
export const sessionImportBodyMaxBytes = 64 * 1024 * 1024;
