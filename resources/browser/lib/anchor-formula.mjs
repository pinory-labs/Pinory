const METHOD_NAMES = new Set([
  "closest", "parent", "parents", "find", "children", "next", "prev", "siblings",
  "filter", "has", "not", "eq", "first", "last"
]);
const SELECTOR_METHODS = new Set([
  "closest", "parent", "parents", "find", "children", "next", "prev", "siblings", "filter", "has", "not"
]);
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function prepareLocator(locator) {
  if (!locator || typeof locator !== "object" || Array.isArray(locator)) return locator;
  const prepared = structuredClone(locator);
  if (!Array.isArray(prepared.candidates)) return prepared;
  prepared.candidates = prepared.candidates.map((candidate) => {
    if (candidate?.strategy !== "anchor") return candidate;
    return prepareAnchorCandidate(candidate);
  });
  return prepared;
}

export function validateAnchorCandidate(candidate) {
  prepareAnchorCandidate(candidate, { validateOnly: true });
}

export function prepareAnchorCandidate(candidate, { validateOnly = false } = {}) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) throw new Error("anchor candidate must be an object");
  if (!candidate.main || typeof candidate.main !== "object" || Array.isArray(candidate.main)) throw new Error("anchor candidate requires main");
  const anchors = Array.isArray(candidate.anchors) ? candidate.anchors : [];
  if (anchors.length < 1 || anchors.length > 8) throw new Error("anchor candidate requires 1 to 8 anchors");
  const prepared = structuredClone(candidate);
  prepared.anchors = anchors.map((anchor, index) => {
    const formula = String(anchor?.formula ?? "").trim();
    if (!formula || formula.length > 1200) throw new Error(`anchor ${index + 1} formula must contain 1 to 1200 characters`);
    const params = anchor?.params && typeof anchor.params === "object" && !Array.isArray(anchor.params) ? anchor.params : {};
    const names = [...formula.matchAll(PLACEHOLDER)].map((match) => match[1]);
    const missing = [...new Set(names.filter((name) => !Object.hasOwn(params, name)))];
    if (missing.length) throw new Error(`anchor ${index + 1} is missing params: ${missing.join(", ")}`);
    const rendered = formula.replace(PLACEHOLDER, (_, name) => escapeFormulaValue(validateOnly ? "value" : params[name]));
    return {
      name: anchor?.name ? String(anchor.name).slice(0, 80) : `anchor-${index + 1}`,
      operations: compileAnchorFormula(rendered)
    };
  });
  return prepared;
}

export function compileAnchorFormula(formula) {
  const source = String(formula ?? "").trim();
  const prefix = source.match(/^\$\(\s*this\s*\)/);
  if (!prefix) throw new Error("anchor formula must start with $(this)");
  let index = prefix[0].length;
  const operations = [];
  while (index < source.length) {
    while (/\s/.test(source[index] ?? "")) index += 1;
    if (index >= source.length) break;
    if (source[index] !== ".") throw new Error(`unexpected anchor formula token at position ${index}`);
    index += 1;
    const match = source.slice(index).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (!match) throw new Error(`anchor formula method is missing at position ${index}`);
    const name = match[0];
    if (!METHOD_NAMES.has(name)) throw new Error(`unsupported anchor formula method ${name}`);
    index += name.length;
    while (/\s/.test(source[index] ?? "")) index += 1;
    let rawArgument = null;
    if (source[index] === "(") {
      const balanced = readBalanced(source, index);
      rawArgument = balanced.content.trim();
      index = balanced.endIndex + 1;
    }
    if (SELECTOR_METHODS.has(name)) {
      if (["find", "closest", "filter", "has", "not"].includes(name) && !rawArgument) throw new Error(`${name}() requires a selector argument`);
      operations.push({ name, selector: rawArgument ? compileSelector(unquote(rawArgument, { preserveNestedEscapes: true })) : null });
    } else if (name === "eq") {
      if (!/^-?\d+$/.test(rawArgument ?? "")) throw new Error("eq() requires an integer argument");
      operations.push({ name, index: Number(rawArgument) });
    } else {
      if (rawArgument) throw new Error(`${name}() does not accept an argument`);
      operations.push({ name });
    }
    if (operations.length > 16) throw new Error("anchor formula has more than 16 operations");
  }
  if (!operations.length) throw new Error("anchor formula requires at least one relation operation");
  return operations;
}

function compileSelector(selector) {
  const source = String(selector ?? "").trim();
  if (!source || source.length > 800) throw new Error("anchor selector must contain 1 to 800 characters");
  return { groups: splitTopLevel(source, ",").map(compileSelectorGroup) };
}

function compileSelectorGroup(source) {
  let index = 0;
  let base = "";
  const predicates = [];
  const setOps = [];
  while (index < source.length) {
    const rest = source.slice(index);
    const pseudo = [":contains(", ":has(", ":not(", ":eq("].find((item) => rest.startsWith(item));
    if (pseudo) {
      const openIndex = index + pseudo.length - 1;
      const balanced = readBalanced(source, openIndex);
      const content = balanced.content.trim();
      const kind = pseudo.slice(1, -1);
      if (kind === "contains") predicates.push({ kind, value: unquote(content) });
      else if (kind === "eq") {
        if (!/^-?\d+$/.test(content)) throw new Error("selector :eq() requires an integer");
        setOps.push({ kind, index: Number(content) });
      } else predicates.push({ kind, selector: compileSelector(content) });
      index = balanced.endIndex + 1;
      continue;
    }
    if (rest.startsWith(":first") && isBoundary(source[index + 6])) {
      setOps.push({ kind: "first" });
      index += 6;
      continue;
    }
    if (rest.startsWith(":last") && isBoundary(source[index + 5])) {
      setOps.push({ kind: "last" });
      index += 5;
      continue;
    }
    base += source[index];
    index += 1;
  }
  return { base: base.trim() || "*", predicates, setOps };
}

function splitTopLevel(source, delimiter) {
  const parts = [];
  let current = "";
  let parenthesis = 0;
  let bracket = 0;
  let quote = null;
  let escaped = false;
  for (const character of source) {
    if (escaped) { current += character; escaped = false; continue; }
    if (quote) {
      current += character;
      if (character === "\\") escaped = true;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"') { quote = character; current += character; continue; }
    if (character === "(") parenthesis += 1;
    else if (character === ")") parenthesis -= 1;
    else if (character === "[") bracket += 1;
    else if (character === "]") bracket -= 1;
    if (character === delimiter && parenthesis === 0 && bracket === 0) { parts.push(current.trim()); current = ""; }
    else current += character;
  }
  if (quote || parenthesis !== 0 || bracket !== 0) throw new Error("anchor selector is unbalanced");
  if (current.trim()) parts.push(current.trim());
  if (!parts.length || parts.length > 12) throw new Error("anchor selector requires 1 to 12 groups");
  return parts;
}

function readBalanced(source, startIndex) {
  if (source[startIndex] !== "(") throw new Error(`expected parenthesis at position ${startIndex}`);
  let depth = 1;
  let quote = null;
  let escaped = false;
  let content = "";
  for (let index = startIndex + 1; index < source.length; index += 1) {
    const character = source[index];
    if (escaped) { content += character; escaped = false; continue; }
    if (quote) {
      content += character;
      if (character === "\\") escaped = true;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"') { quote = character; content += character; continue; }
    if (character === "(") { depth += 1; content += character; continue; }
    if (character === ")") {
      depth -= 1;
      if (depth === 0) return { content, endIndex: index };
      content += character;
      continue;
    }
    content += character;
  }
  throw new Error("anchor formula has an unclosed parenthesis");
}

function unquote(value, { preserveNestedEscapes = false } = {}) {
  const source = String(value ?? "").trim();
  const quote = source[0];
  if (!source || !["'", '"'].includes(quote) || source.at(-1) !== quote) throw new Error("anchor selector arguments must be quoted strings");
  let result = "";
  let escaped = false;
  for (let index = 1; index < source.length - 1; index += 1) {
    const character = source[index];
    if (escaped) {
      if (preserveNestedEscapes && character !== quote && character !== "n" && character !== "t") result += `\\${character}`;
      else result += character === "n" ? "\n" : character === "t" ? "\t" : character;
      escaped = false;
    }
    else if (character === "\\") escaped = true;
    else result += character;
  }
  if (escaped) result += "\\";
  return result;
}

function escapeFormulaValue(value) {
  return String(value ?? "")
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'")
    .replaceAll('"', '\\"')
    .replace(/[\r\n]/g, " ");
}

function isBoundary(value) {
  return !value || !/[A-Za-z0-9_-]/.test(value);
}
