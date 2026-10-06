import { markRaw } from "vue";
import type { AppDefinition } from "../../shared/apps";
import NativeFileApp from "../components/NativeFileApp.vue";

// Renderer registration is an implementation detail; the App still owns a
// normal connection and participates in the same workspace lifecycle.
export const nativeAppViews = { files: markRaw(NativeFileApp) } satisfies Record<NonNullable<AppDefinition["renderer"]>, unknown>;
