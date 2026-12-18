export type SourcePolicy = {
  catalog: Record<string, { protocol: string; base: string }>;
  runtime: Record<string, Selection>;
  packages: Record<string, Selection>;
};
type Selection = { mode: "fixed"; source: string } | { mode: "auto"; sources: string[] };
export function downloadPolicy(input?: unknown): SourcePolicy;
export function resetSourceRankings(): void;
