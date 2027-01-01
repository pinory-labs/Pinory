import { linuxBinaryStorageAvailable } from "./anchored-files.ts";
import { LinuxBinaryStorage } from "./linux-binary-storage.ts";
import { NativeBinaryStorage, nativeBinaryExecutable } from "./native-binary-storage.ts";
import type { BinaryStorage } from "./binary-storage.ts";

let storage: BinaryStorage | null | undefined;
export function localBinaryStorage(): BinaryStorage | undefined {
  if (storage !== undefined) return storage ?? undefined;
  if (linuxBinaryStorageAvailable()) return storage = new LinuxBinaryStorage();
  const executable = nativeBinaryExecutable();
  if (executable) return storage = new NativeBinaryStorage(executable);
  storage = null;
}
