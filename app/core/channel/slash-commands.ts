export type ChannelSlashCommandName = "help" | "new" | "reset" | "stop" | "compact";

export type ChannelSlashCommand = {
  name: ChannelSlashCommandName;
  args: string;
};

const commandNames = new Set<ChannelSlashCommandName>(["help", "new", "reset", "stop", "compact"]);

export function parseChannelSlashCommand(text: string): ChannelSlashCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;

  const match = /^\/([A-Za-z][A-Za-z0-9_-]*)(?:\s+([\s\S]*))?$/u.exec(trimmed);
  if (!match) return null;

  const name = match[1]?.toLowerCase();
  if (!isChannelSlashCommandName(name)) return null;

  return {
    name,
    args: match[2]?.trim() ?? ""
  };
}

function isChannelSlashCommandName(value: string | undefined): value is ChannelSlashCommandName {
  return Boolean(value && commandNames.has(value as ChannelSlashCommandName));
}

