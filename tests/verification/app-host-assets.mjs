import { readFileSync } from "node:fs";
import { join } from "node:path";

export function serveAppHostAsset(response, directory, pathname) {
  if (!/^\/(?:host|assets\/[\w-]+)\.(?:js|css)$/.test(pathname)) {
    response.writeHead(404).end();
    return;
  }
  const body = readFileSync(join(directory, pathname.slice(1)), { throwIfNoEntry: false });
  if (!body) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "content-type": pathname.endsWith(".css") ? "text/css" : "text/javascript" }).end(body);
}
