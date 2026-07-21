const recentMediaBlockPattern = /<recent_media>[\s\S]*?<\/recent_media>/g;

export function stripPromptMetadataBlocks(text: string): string {
  return text.replace(recentMediaBlockPattern, "").replace(/\n{3,}/g, "\n\n").trim();
}
