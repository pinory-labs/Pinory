import { useLayoutEffect, useState } from "react";
import { observable, runInAction } from "mobx";

/** Optional React adapter. The App protocol and createAppClient remain framework independent.
 * Each committed mount owns a fresh controller, including StrictMode replays. */
export function useAppController<
  P extends object,
  C extends { mount(): void; dispose(): void },
>(create: (props: P) => C, input: P) {
  const [props] = useState(() => observable(input, {}, { deep: false }));
  const [controller, setController] = useState<C | null>(null);
  useLayoutEffect(() => {
    runInAction(() => Object.assign(props, input));
  });
  useLayoutEffect(() => {
    const instance = create(props);
    setController(instance);
    return () => instance.dispose();
  }, [create, props]);
  useLayoutEffect(() => {
    controller?.mount();
  }, [controller]);
  return controller;
}

/** Wait for the current React commit before measuring, focusing or scrolling DOM. */
export function afterAppLayout<T>(callback?: () => T): Promise<T | undefined> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => resolve(callback?.())),
  );
}

export function appClasses(
  ...values: Array<string | false | null | undefined | Record<string, unknown>>
) {
  return values
    .flatMap((value) =>
      typeof value === "string"
        ? [value]
        : value
          ? Object.keys(value).filter((key) => value[key])
          : [],
    )
    .join(" ");
}
