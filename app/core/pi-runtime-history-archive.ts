import { SessionManager, type SessionEntry, type SessionHeader } from "@earendil-works/pi-coding-agent";
import { sessionCacheCoverage, type CacheCoverage } from "../shared/cache-usage.ts";
import type { RuntimeHistoryRecord, RuntimeHistorySnapshot } from "./pi-runtime-history-index.ts";

const Kind = {
  Other: 0, User: 1, Assistant: 2, FinishedAssistant: 3, System: 4, Checkpoint: 5, BranchStart: 6,
  Edit: 7, Model: 8, Thinking: 9, Router: 10, Collaboration: 11
} as const;

function kind(entry: SessionEntry): number {
  switch (entry.type) {
    case "message":
      switch (entry.message.role) {
        case "user": return Kind.User;
        case "system": return Kind.System;
        case "toolResult": return entry.message.toolName === "collaborate" ? Kind.Collaboration : Kind.Other;
        case "assistant": return entry.message.stopReason === "stop" || entry.message.stopReason === "aborted"
          ? Kind.FinishedAssistant : Kind.Assistant;
        default: return Kind.Other;
      }
    case "compaction": return Kind.Checkpoint;
    case "branch_summary": return Kind.BranchStart;
    case "context_edit": return Kind.Edit;
    case "model_change": return Kind.Model;
    case "thinking_level_change": return Kind.Thinking;
    case "custom": return entry.customType === "pi.virtual-model-state" ? Kind.Router : Kind.Other;
    case "custom_message": return entry.customType === "pinory.collaboration.results" ? Kind.Collaboration : Kind.Other;
    default: return Kind.Other;
  }
}

// The index writer caps each block at 256 entries; the low byte is the row.
const at = (block: number, row: number) => block * 256 + row;

/** The native manager owns the writable tail. The verified prior revision is
 * immutable, with only its ancestry directory and working entries resident. */
export class RuntimeHistoryArchive {
  readonly header: SessionHeader;
  readonly leafId: string | null;
  readonly labels = new Map<string, { label: string; timestamp: string }>();
  readonly name: string | undefined;
  readonly stats = SessionManager.accumulateEntryStatistics([]);
  readonly cacheCoverage: CacheCoverage;
  private readonly slots = new Map<string, number>();
  private readonly parents: Int32Array;
  private readonly kinds: Uint8Array;
  private readonly physical: Uint8Array;
  private readonly metadata = new Map<number, string>();
  private working = new Map<number, SessionEntry>();
  private projection?: { leaf: string | null; last?: SessionEntry; entries: SessionEntry[] };

  private readonly snapshot: RuntimeHistorySnapshot;
  private readonly restore: (record: RuntimeHistoryRecord, working: boolean) => SessionEntry;

  constructor(snapshot: RuntimeHistorySnapshot, restore: (record: RuntimeHistoryRecord, working: boolean) => SessionEntry) {
    this.snapshot = snapshot;
    this.restore = restore;
    this.parents = new Int32Array(snapshot.length * 256);
    this.kinds = new Uint8Array(this.parents.length);
    this.physical = new Uint8Array(this.parents.length);
    let header: SessionHeader | undefined;
    let leafId: string | null = null;
    let name: string | undefined;
    let coverage: CacheCoverage | undefined;
    snapshot.visit((records, block) => {
      if (records.length > 256) throw new Error("Invalid runtime history block");
      for (const [row, { entry }] of records.entries()) {
        if (!header && entry.type === "session") { header = entry; continue; }
        if (!header || entry.type === "session" || typeof entry.id !== "string" || this.slots.has(entry.id)) {
          throw new Error("Invalid runtime history entries");
        }
        const parent = entry.parentId ? this.slots.get(entry.parentId) : -1;
        // Let the normal reader handle damaged or non-append-ordered trees.
        if (parent === undefined) throw new Error("Unresolved runtime history parent");
        const slot = at(block, row);
        this.slots.set(entry.id, slot);
        this.parents[slot] = parent;
        const tag = kind(entry);
        this.kinds[slot] = tag;
        if (entry.type === "message" && entry.message.role === "assistant" && entry.message.api !== "pi-virtual") this.physical[slot] = 1;
        leafId = entry.id;
        if (entry.type === "context_edit") this.metadata.set(slot, entry.targetId);
        if (entry.type === "compaction") this.metadata.set(slot, entry.firstKeptEntryId);
        if (entry.type === "label") {
          if (entry.label) this.labels.set(entry.targetId, { label: entry.label, timestamp: entry.timestamp });
          else this.labels.delete(entry.targetId);
        }
        if (entry.type === "session_info") name = entry.name?.trim() || undefined;
      }
      SessionManager.accumulateEntryStatistics(this.statRows(records), this.stats);
      coverage = sessionCacheCoverage(records.map(row => row.entry), coverage);
    });
    if (!header) throw new Error("Missing runtime history header");
    this.header = header;
    this.leafId = leafId;
    this.name = name;
    this.cacheCoverage = coverage!;
  }

  get size() { return this.slots.size; }
  has(id: string) { return this.slots.has(id); }
  /** Undefined means the leaf belongs to Pi's writable tail, not this archive. */
  countUserTurns(leaf: string): number | undefined {
    const start = this.slots.get(leaf);
    if (start === undefined) return undefined;
    let count = 0;
    for (let slot = start; slot >= 0; slot = this.parents[slot]!) {
      if (this.kinds[slot] === Kind.User) count++;
    }
    return count;
  }

  contains(leaf: string, id: string) {
    const target = this.slots.get(id);
    if (target === undefined) return false;
    for (let slot = this.slots.get(leaf) ?? -1; slot >= target; slot = this.parents[slot]!) {
      if (slot === target) return true;
    }
    return false;
  }

  private *statRows(records: RuntimeHistoryRecord[]): IterableIterator<{ entry: SessionEntry; toolCalls?: number }> {
    for (const row of records) if (row.entry.type !== "session") {
      const saved = row.payload?.toolCalls;
      const needsContent = row.entry.type === "message" && row.entry.message.role === "assistant" && saved === undefined && row.payload;
      yield { entry: needsContent ? this.restore(row, false) : row.entry, toolCalls: saved };
    }
  }

  get(id: string): SessionEntry | undefined {
    const slot = this.slots.get(id);
    if (slot !== undefined) return this.working.get(slot) ?? this.restore(this.snapshot.block(slot >> 8)[slot & 255]!, false);
  }

  *values(): IterableIterator<SessionEntry> {
    for (let block = 0; block < this.snapshot.length; block++) {
      const batch = this.snapshot.block(block);
      for (const [row, record] of batch.entries()) if (record.entry.type !== "session") {
        yield this.working.get(at(block, row)) ?? this.restore(record, false);
      }
    }
  }

  branch(leaf: string, purpose?: "tools" | "router" | "collaboration"): SessionEntry[] {
    const path: number[] = [];
    const filter = purpose === "tools" ? Kind.System : purpose === "router" ? Kind.Router
      : purpose === "collaboration" ? Kind.Collaboration : undefined;
    for (let slot = this.slots.get(leaf) ?? -1; slot >= 0; slot = this.parents[slot]!) {
      if (filter === undefined || this.kinds[slot] === filter) path.push(slot);
    }
    return this.materialize(path.reverse());
  }

  /** Keep the cut and unfinished-turn dependencies available to Pi. This is
   * only a projection input, never a replacement for the public branch. */
  projectionBranch(leaf: string | null, tail: SessionEntry[]): SessionEntry[] {
    const last = tail.at(-1);
    const cached = this.projection;
    if (cached && cached.leaf === leaf && cached.last === last) return [...cached.entries, ...tail];
    const edits = new Set<string>();
    let cutoff: number | undefined;
    for (let i = tail.length - 1; i >= 0; i--) {
      const entry = tail[i]!;
      if (entry.type === "context_edit") edits.add(entry.targetId);
      else if (cutoff === undefined && entry.type === "compaction") {
        cutoff = this.slots.get(entry.firstKeptEntryId) ?? -1;
      }
    }
    const start = leaf === null ? -1 : this.slots.get(leaf) ?? -1;
    // First identify the cut and all branch-local edits, including ones saved
    // before the checkpoint. Edits may suppress an otherwise final reply.
    let checkpoint = -1;
    for (let slot = start; slot >= 0; slot = this.parents[slot]!) {
      if (this.kinds[slot] === Kind.Edit) edits.add(this.metadata.get(slot)!);
      if (cutoff === undefined && this.kinds[slot] === Kind.Checkpoint) {
        checkpoint = slot;
        cutoff = this.slots.get(this.metadata.get(slot)!) ?? -1;
      }
    }
    // Non-ancestor cut IDs are never found by Pi and so retain no earlier range.
    let keep = cutoff === undefined;
    if (cutoff !== undefined && cutoff >= 0 && cutoff !== checkpoint) {
      for (let slot = checkpoint >= 0 ? this.parents[checkpoint]! : start; slot >= 0; slot = this.parents[slot]!) {
        if (slot === cutoff) { keep = true; break; }
      }
    }
    const uncertainStops = new Set<number>();
    for (const id of edits) {
      const slot = this.slots.get(id);
      if (slot !== undefined && this.kinds[slot] === Kind.FinishedAssistant) uncertainStops.add(slot);
    }
    const selected: number[] = [];
    let searchTurn = true, hasAssistant = false, hasPhysical = false, hasModel = false, hasThinking = false;
    for (let slot = start; slot >= 0; slot = this.parents[slot]!) {
      const tag = this.kinds[slot];
      if (slot === checkpoint) { selected.push(slot); continue; }
      const beforeCheckpoint = checkpoint < 0 || slot < checkpoint;
      const assistant = tag === Kind.Assistant || tag === Kind.FinishedAssistant;
      const setting = assistant && !hasAssistant || this.physical[slot] && !hasPhysical
        || tag === Kind.Model && !hasModel || tag === Kind.Thinking && !hasThinking;
      if (assistant) hasAssistant = true;
      if (this.physical[slot]) hasPhysical = true;
      if (tag === Kind.Model) hasModel = true;
      if (tag === Kind.Thinking) hasThinking = true;
      const turnInput = beforeCheckpoint && searchTurn && (tag === Kind.User || tag === Kind.FinishedAssistant || tag === Kind.BranchStart);
      if (!beforeCheckpoint || keep || turnInput || setting || tag === Kind.Edit) selected.push(slot);
      if (beforeCheckpoint && (tag === Kind.BranchStart || tag === Kind.FinishedAssistant && !uncertainStops.has(slot))) searchTurn = false;
      if (slot === cutoff) keep = false;
    }
    const entries = this.materialize(selected.reverse(), true);
    this.projection = { leaf, last, entries };
    return [...entries, ...tail];
  }

  private materialize(slots: number[], working = false): SessionEntry[] {
    let block = -1;
    let batch: RuntimeHistoryRecord[] | undefined;
    const retained = working ? new Map<number, SessionEntry>() : undefined;
    const entries = slots.map(slot => {
      let entry = this.working.get(slot);
      if (!entry) {
        if (block !== slot >> 8) { block = slot >> 8; batch = this.snapshot.block(block); }
        entry = this.restore(batch![slot & 255]!, working);
      }
      retained?.set(slot, entry);
      return entry;
    });
    if (retained) this.working = retained;
    return entries;
  }
}
