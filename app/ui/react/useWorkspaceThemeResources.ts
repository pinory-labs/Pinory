import { useEffect, useMemo, useState } from "react";
import { parseWorkspaceStylesheet } from "../../../resources/extension-runtime/workspace-theme-styles";
import { WorkspacePresentationError } from "../app/workspace-presentation";

export type LoadWorkspaceResource = (path: string, signal: AbortSignal) => Promise<Blob>;
type Source = { path: string; load: LoadWorkspaceResource };
type Decoded<T> = { value: T; dispose?: () => void };

async function loadImage(blob: Blob): Promise<Decoded<string>> {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { value: url, dispose: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

const loadStyle = async (blob: Blob) => ({ value: parseWorkspaceStylesheet(new Uint8Array(await blob.arrayBuffer())) });

function useResource<T>(path: string | undefined, load: LoadWorkspaceResource | undefined,
  decode: (blob: Blob) => Promise<Decoded<T>>) {
  const source = useMemo(() => path && load ? { path, load } : undefined, [path, load]);
  const [result, setResult] = useState<{ source: Source; value?: T; invalid?: boolean }>();
  useEffect(() => {
    if (!source) return;
    const abort = new AbortController();
    let decoded: Decoded<T> | undefined;
    void (async () => {
      let blob: Blob;
      try { blob = await source.load(source.path, abort.signal); }
      catch (error) {
        if (!abort.signal.aborted) setResult({ source,
          invalid: error instanceof WorkspacePresentationError && [404, 410].includes(error.status) });
        return;
      }
      if (abort.signal.aborted) return;
      decoded = await decode(blob);
      if (abort.signal.aborted) decoded.dispose?.();
      else setResult({ source, value: decoded.value });
    })().catch(() => {
      if (!abort.signal.aborted) setResult({ source, invalid: true });
    });
    return () => { abort.abort(); decoded?.dispose?.(); };
  }, [source, decode]);
  if (!path) return { ready: true };
  if (!source) return { ready: false };
  if (result?.source !== source) return { ready: false };
  return result.value === undefined ? { ready: false, failed: result.invalid } : { ready: true, value: result.value };
}

export function useWorkspaceThemeResources(wallpaperPath?: string, stylesheetPath?: string, load?: LoadWorkspaceResource) {
  const wallpaper = useResource(wallpaperPath, load, loadImage);
  const styles = useResource(stylesheetPath, load, loadStyle);
  const failed: "wallpaper" | "stylesheet" | undefined = wallpaper.failed ? "wallpaper" : styles.failed ? "stylesheet" : undefined;
  return { wallpaper: wallpaper.value, styles: styles.value, ready: wallpaper.ready && styles.ready,
    failed } as const;
}

export function useWorkspaceThemeImage(path?: string, load?: LoadWorkspaceResource) {
  return useResource(path, load, loadImage);
}
