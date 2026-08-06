export type SessionPathEntry = {
  id: string;
  parentId?: string | null;
};

export type SessionPathResolution<T extends SessionPathEntry> = {
  path: T[];
  continuationLeafId: string | null;
  recovered: boolean;
  missingParentId?: string;
};

type WalkResult<T extends SessionPathEntry> = {
  path: T[];
  complete: boolean;
  brokenEntry?: T;
  missingParentId?: string;
};

export function resolveSessionEntryPath<T extends SessionPathEntry>(
  entries: readonly T[],
  requestedLeafId: string | null | undefined
): SessionPathResolution<T> {
  if (requestedLeafId === null) return { path: [], continuationLeafId: null, recovered: false };

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const target = requestedLeafId ? byId.get(requestedLeafId) : entries[entries.length - 1];
  if (!target) return { path: [], continuationLeafId: null, recovered: false };

  const targetWalk = walkToRoot(target, byId);
  if (targetWalk.complete) {
    return { path: targetWalk.path, continuationLeafId: target.id, recovered: false };
  }

  const brokenIndex = targetWalk.brokenEntry
    ? entries.findIndex((entry) => entry.id === targetWalk.brokenEntry?.id)
    : -1;
  for (let index = brokenIndex - 1; index >= 0; index -= 1) {
    const candidate = entries[index];
    if (!candidate) continue;
    const fallbackWalk = walkToRoot(candidate, byId);
    if (!fallbackWalk.complete) continue;
    return {
      path: [...fallbackWalk.path, ...targetWalk.path],
      continuationLeafId: candidate.id,
      recovered: true,
      ...(targetWalk.missingParentId ? { missingParentId: targetWalk.missingParentId } : {})
    };
  }

  return {
    path: targetWalk.path,
    continuationLeafId: null,
    recovered: false,
    ...(targetWalk.missingParentId ? { missingParentId: targetWalk.missingParentId } : {})
  };
}

function walkToRoot<T extends SessionPathEntry>(entry: T, byId: ReadonlyMap<string, T>): WalkResult<T> {
  const reversed: T[] = [];
  const seen = new Set<string>();
  let current: T | undefined = entry;
  while (current) {
    if (seen.has(current.id)) {
      return { path: reversed.reverse(), complete: false, brokenEntry: current, missingParentId: current.id };
    }
    seen.add(current.id);
    reversed.push(current);
    if (!current.parentId) return { path: reversed.reverse(), complete: true };
    const parent = byId.get(current.parentId);
    if (!parent) {
      return {
        path: reversed.reverse(),
        complete: false,
        brokenEntry: current,
        missingParentId: current.parentId
      };
    }
    current = parent;
  }
  return { path: reversed.reverse(), complete: true };
}
