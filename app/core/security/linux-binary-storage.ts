import { constants, linkSync, renameSync, unlinkSync } from "node:fs";
import { opendir, unlink } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { AnchoredDirectory, binaryFileVersion } from "./anchored-files.ts";
import { staleBinaryFile, uncertainBinarySave, unsupportedBinaryStorage, type BinaryLocation, type BinaryStageLocation, type BinaryStorage } from "./binary-storage.ts";

function assertReplaceable(directory: AnchoredDirectory, name: string, info: ReturnType<AnchoredDirectory["stat"]>) {
  if (!info) return;
  if (info.dev !== directory.statDirectory().dev || info.uid !== BigInt(process.getuid!()) || (info.mode & 0o200n) === 0n
    || (info.mode & 0o7077n) !== 0n) throw unsupportedBinaryStorage();
  directory.requireWritable(name);
}

export class LinuxBinaryStorage implements BinaryStorage {
  readonly canOverwrite = true;

  async inspect({ path, signal }: BinaryLocation) {
    const directory = await AnchoredDirectory.open(dirname(path), signal);
    try {
      directory.assertCurrent();
      const name = basename(path), entry = directory.stat(name);
      assertReplaceable(directory, name, entry);
      return entry === undefined ? { exists: false as const } : { exists: true as const, version: binaryFileVersion(entry) };
    } finally { await directory.close(); }
  }

  async openRead({ path, signal, anchor }: BinaryLocation) {
    const directory = await AnchoredDirectory.open(dirname(path), signal, "document", anchor);
    try {
      const name = basename(path), before = directory.stat(name);
      if (!before) throw staleBinaryFile();
      if (before.dev !== directory.statDirectory().dev) throw unsupportedBinaryStorage();
      const version = binaryFileVersion(before);
      const file = await directory.openFile(name);
      try {
        if (anchor && !await directory.containsFileMount(file)) throw unsupportedBinaryStorage();
        const verify = async () => {
          directory.assertCurrent();
          const entry = directory.stat(name);
          if (!entry || binaryFileVersion(entry) !== version || binaryFileVersion(await file.stat({ bigint: true })) !== version)
            throw staleBinaryFile();
        };
        return { size: Number(before.size), version, verify, read: file.read.bind(file), close: async () => {
          try { await file.close(); } finally { await directory.close(); }
        } };
      } catch (error) { await file.close(); throw error; }
    } catch (error) { await directory.close(); throw error; }
  }

  async openWrite({ path, signal }: BinaryLocation, { root, parts, name: temp }: BinaryStageLocation, expectedVersion?: string) {
    const destination = await AnchoredDirectory.open(dirname(path), signal);
    try {
      const name = basename(path);
      const checkDestination = () => {
        destination.assertCurrent();
        const current = destination.stat(name);
        if (expectedVersion === undefined ? current !== undefined : !current || binaryFileVersion(current) !== expectedVersion)
          throw staleBinaryFile();
        assertReplaceable(destination, name, current);
        return current;
      };
      const original = checkDestination();
      const staging = await AnchoredDirectory.openPrivateStage(root, parts, signal);
      try {
        if (staging.statDirectory().dev !== destination.statDirectory().dev || await staging.mountId() !== await destination.mountId())
          throw unsupportedBinaryStorage();
        await recoverStages(staging);
        const file = await staging.openFile(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
        let stagedVersion: string | undefined, published = false;
        return {
          write: file.write.bind(file),
          async flush() {
            // Only owner-private mode bits can be retained by this adapter.
            if (original) await file.chmod(Number(original.mode & 0o700n));
            await file.sync();
            stagedVersion = binaryFileVersion(await file.stat({ bigint: true }));
          },
          async commit() {
            checkDestination(); staging.assertCurrent();
            const staged = staging.stat(temp);
            if (!staged || binaryFileVersion(staged) !== stagedVersion) throw staleBinaryFile();
            try {
              if (original) { renameSync(staging.entry(temp), destination.entry(name)); published = true; }
              else {
                try { linkSync(staging.entry(temp), destination.entry(name)); }
                catch (error) {
                  if ((error as NodeJS.ErrnoException).code === "EEXIST") throw staleBinaryFile();
                  throw error;
                }
                published = true;
                unlinkSync(staging.entry(temp));
              }
              const result = destination.stat(name);
              if (!result || result.ino !== staged.ino || result.dev !== staged.dev) throw uncertainBinarySave();
              return binaryFileVersion(result);
            } catch (error) { if (published) throw uncertainBinarySave(); throw error; }
          },
          async close() {
            try {
              try { await file.close(); } catch (error) { if (!published) throw error; }
              finally {
                try { await removeStage(staging.entry(temp)); }
                catch (error) {
                  if (!published) throw error;
                  console.warn("[Pinory] Unable to remove a published App file stage", (error as NodeJS.ErrnoException).code);
                }
              }
            } finally { try { await staging.close(); } finally { await destination.close(); } }
          },
        };
      } catch (error) { await staging.close(); throw error; }
    } catch (error) { await destination.close(); throw error; }
  }
}

const stageName = /^stage-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

async function removeStage(path: string) {
  await unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; });
}

async function recoverStages(directory: AnchoredDirectory) {
  const cursor = await opendir(directory.contentsPath());
  try {
    for (let count = 0; count < 128; count++) {
      const entry = await cursor.read();
      if (!entry) break;
      if (!entry.isFile() || !stageName.test(entry.name)) continue;
      const stat = directory.stat(entry.name);
      if (stat?.isFile() && Number(stat.mtimeMs) < Date.now() - 24 * 60 * 60_000) await removeStage(directory.entry(entry.name));
    }
  } finally { await cursor.close(); }
}
