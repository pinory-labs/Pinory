import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { normalizePath } from "vite";

// Shared UI source must bind its hooks and observables to the consuming App.
const singletons = ["react", "react-dom", "mobx", "mobx-react-lite"];

export function appUiDependencies(appRoot) {
  const owner = existsSync(join(appRoot, "ui/package.json")) ? join(appRoot, "ui") : appRoot;
  const file = join(owner, "package.json");
  const manifest = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const declared = { ...manifest.dependencies, ...manifest.devDependencies };
  return {
    name: "pinory-app-owned-ui-dependencies",
    config() { return { resolve: { dedupe: singletons } }; },
    generateBundle(_, bundle) {
      const roots = new Map();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const raw of Object.keys(chunk.modules)) {
          const id = normalizePath(raw.split("?")[0]);
          const name = id.split("/node_modules/").at(-1)?.split("/")[0];
          if (!id.includes("/node_modules/") || !singletons.includes(name)) continue;
          if (!roots.has(name)) {
            const local = join(owner, "node_modules", name);
            if (!declared[name] || !existsSync(join(local, "package.json")))
              throw new Error(`${owner}: declare and install ${name} in the App before building its UI`);
            roots.set(name, normalizePath(realpathSync(local)));
          }
          if (!id.startsWith(roots.get(name) + "/"))
            throw new Error(`${chunk.fileName}: ${id} is not the App's ${name} (${roots.get(name)})`);
        }
      }
    },
  };
}
