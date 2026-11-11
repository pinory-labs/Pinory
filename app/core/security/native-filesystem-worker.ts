import { parentPort } from 'node:worker_threads';
import { NativeDirectoryHandle, nativeEntryMetadata } from '../../../resources/extension-runtime/native-directory.ts';
import { readNativeFile } from '../../../resources/extension-runtime/native-file-read.ts';

// Trusted OS adapter, not an extension worker. It neither makes grants nor
// accepts arbitrary operations. Core resolves and authorizes the directory.
let directory: NativeDirectoryHandle | undefined;
let directoryPath: string | undefined;
parentPort!.on('message', (input: { path?: string; limit: number; showHidden: boolean; excludeNames: string[]; entry?: boolean; file?: boolean }) => {
  try {
    if (input.file) {
      if (!input.path) throw new Error('Missing file path');
      const file = readNativeFile(input.path);
      parentPort!.postMessage({ entries: [], done: true, file }, [file.bytes.buffer as ArrayBuffer]);
      return;
    }
    if (input.entry) {
      if (!input.path) throw new Error('Missing file path');
      parentPort!.postMessage({ entries: [nativeEntryMetadata(input.path)], done: true });
      return;
    }
    if (directory && input.path !== directoryPath) { directory.close(); directory = undefined; }
    if (!directory) {
      if (!input.path) throw new Error('Missing directory path');
      directory = new NativeDirectoryHandle(input.path);
      directoryPath = input.path;
    }
    const page = directory.read(input);
    if (page.done) { directory = undefined; directoryPath = undefined; }
    parentPort!.postMessage(page);
  } catch (error) {
    try { directory?.close(); } catch { /* Preserve the actual OS error. */ }
    directory = undefined; directoryPath = undefined;
    const cause = error as NodeJS.ErrnoException;
    parentPort!.postMessage({ error: { message: cause.message, code: cause.code } });
  }
});
