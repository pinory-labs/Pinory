import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** Production, preview and real-component fixtures must compile the same UI. */
export function hostUiPlugins() {
  return [react(), tailwindcss()];
}
