/** Opaque HTTP transports. Their project comes from the route or the authenticated App view. */
export const extensionHttpRoute = /^\/api\/extensions\/http\/(app|plugin)\/([^/]+)\/([^/]+)\/([^/]+)(\/.*)?$/;
export const appViewHttpRoute = /^\/api\/apps\/view\/([^/]+)\/_api\/([^/]+)(\/.*)?$/;

export function isExtensionHttpRoute(path: string): boolean {
  return extensionHttpRoute.test(path) || appViewHttpRoute.test(path);
}

export function extensionRouteProjectId(path: string): string | undefined {
  const project = path.match(extensionHttpRoute)?.[2];
  if (project) return decodeURIComponent(project);
}
