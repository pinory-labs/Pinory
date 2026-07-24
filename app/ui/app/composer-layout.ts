export type ComposerLayoutMetrics = {
  editorHeight: number;
  composerWidth: number;
  hasAttachments: boolean;
};

export function shouldExpandComposer(metrics: ComposerLayoutMetrics): boolean {
  return metrics.hasAttachments || metrics.editorHeight > 52 || metrics.composerWidth < 620;
}
