import { readFileSync } from "node:fs";

// One package-owned source of truth for every transport's handshake.
const manifest = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
export const browserServerInfo = Object.freeze({ name: manifest.id, version: manifest.version });
