
export const supportedApis = new Set([
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai"
]);

export function resolveTemplateConfigValue(value: string, env?: Record<string, string>): string | undefined {
  if (!value) return undefined;
  if (value.startsWith("!")) {
    throw new Error("拉取模型暂不执行命令型 API Key，请填写真实 key 或 $ENV 环境变量。");
  }

  let resolved = "";
  let index = 0;
  while (index < value.length) {
    const dollarIndex = value.indexOf("$", index);
    if (dollarIndex < 0) {
      resolved += value.slice(index);
      break;
    }

    resolved += value.slice(index, dollarIndex);
    const nextChar = value[dollarIndex + 1];
    if (nextChar === "$" || nextChar === "!") {
      resolved += nextChar;
      index = dollarIndex + 2;
      continue;
    }

    if (nextChar === "{") {
      const endIndex = value.indexOf("}", dollarIndex + 2);
      if (endIndex < 0) {
        resolved += "$";
        index = dollarIndex + 1;
        continue;
      }
      const name = value.slice(dollarIndex + 2, endIndex);
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        const envValue = env?.[name] ?? process.env[name];
        if (!envValue) throw new Error(`环境变量 ${name} 未设置`);
        resolved += envValue;
      } else {
        resolved += value.slice(dollarIndex, endIndex + 1);
      }
      index = endIndex + 1;
      continue;
    }

    const match = value.slice(dollarIndex + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (match) {
      const envValue = env?.[match[0]] ?? process.env[match[0]];
      if (!envValue) throw new Error(`环境变量 ${match[0]} 未设置`);
      resolved += envValue;
      index = dollarIndex + 1 + match[0].length;
      continue;
    }

    resolved += "$";
    index = dollarIndex + 1;
  }
  return resolved;
}

export function strictToolCompatKey(api: string | undefined): "supportsStrictMode" | "supportsStrictTools" {
  return api === "anthropic-messages" ? "supportsStrictTools" : "supportsStrictMode";
}
