export type StreamingTextProjectionResult = {
  text: string;
};

export class StreamingTextProjection {
  private text = "";
  private activeContentIndex: number | null = null;
  private activeBlockHasText = false;
  reset(text: string, contentIndex: number | null, blockHasText: boolean): StreamingTextProjectionResult {
    this.text = text;
    this.activeContentIndex = contentIndex;
    this.activeBlockHasText = blockHasText;
    return this.snapshot();
  }

  apply(update: {
    type: string;
    contentIndex: number;
    delta?: string;
    formattedText?: string;
    blockHasText?: boolean;
  }): StreamingTextProjectionResult {
    if (update.type === "text_start" || update.type === "text_end") {
      this.text = update.formattedText ?? this.text;
      this.activeContentIndex = update.contentIndex;
      this.activeBlockHasText = update.blockHasText === true;
      return this.snapshot();
    }

    if (update.type === "text_delta" && typeof update.delta === "string") {
      if (this.activeContentIndex !== update.contentIndex) {
        this.activeContentIndex = update.contentIndex;
        this.activeBlockHasText = false;
      }
      if (update.delta.length > 0) {
        if (!this.activeBlockHasText && this.text.length > 0) this.text += "\n\n";
        this.text += update.delta;
        this.activeBlockHasText = true;
      }
    }

    return this.snapshot();
  }

  private snapshot(): StreamingTextProjectionResult {
    return { text: this.text };
  }
}
