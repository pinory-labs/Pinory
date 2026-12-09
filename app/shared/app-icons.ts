/** The same shapes are used by the launcher and generated home-screen icons. */
export const appIconShapes = {
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M3 10h18"/>',
  document: '<path d="M6 3h8l4 4v14H6Z"/><path d="M14 3v5h4M9 12h6M9 16h6"/>',
  code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
  chart: '<path d="M4 3v17h17M8 16v-5m5 5V6m5 10V9"/>',
  app: '<rect x="4" y="4" width="6" height="6" rx="1.5"/><rect x="14" y="4" width="6" height="6" rx="1.5"/><rect x="4" y="14" width="6" height="6" rx="1.5"/><rect x="14" y="14" width="6" height="6" rx="1.5"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.8 8.2-2.1 5.5-5.5 2.1 2.1-5.5z"/>',
  checklist: '<rect x="4" y="3.5" width="16" height="17" rx="3"/><path d="m7.6 9.1 1.2 1.2 2-2m-3.2 6.9 1.2 1.2 2-2m2.6-4.7h3.1m-3.1 6.1h3.1"/>',
  store: '<path d="M6 8h12l1.6 10.2a2 2 0 0 1-2 2.3H6.4a2 2 0 0 1-2-2.3L6 8z"/><path d="M9 10V6a3 3 0 0 1 6 0v4"/>',
};

export type AppIconName = keyof typeof appIconShapes;
export function isAppIconName(value: unknown): value is AppIconName {
  return typeof value === "string" && Object.hasOwn(appIconShapes, value);
}
