import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { text } from "node:stream/consumers";
import ts from "typescript";
import yauzl from "yauzl";
import { themeAuthorFiles } from "./theme-author-kit.mjs";

// Compare public names and parameter counts, not the SDK implementation text.
function inventory(members, prefix = "", result = new Map()) {
  for (const member of members) {
    const name = prefix + member.name.text;
    const value = member.initializer ?? member.type;
    if (value?.properties || value?.members) inventory(value.properties ?? value.members, name + ".", result);
    else if (name === "version") result.set(name, Number((value.literal ?? value).text));
    else result.set(name, (member.parameters ?? value?.parameters ?? []).length);
  }
  return result;
}

function findNode(root, match) {
  const visit = node => match(node) ? node : ts.forEachChild(node, visit);
  const found = visit(root);
  if (!found) throw Error(`Cannot find theme API in ${root.fileName}`);
  return found;
}

export async function checkThemeSdk(root, docs, guides, errors) {
  const parse = path => ts.createSourceFile(path, readFileSync(resolve(root,path),"utf8"), ts.ScriptTarget.Latest);
  const runtime = parse("resources/extension-runtime/theme-sdk.js");
  const types = parse("sdk/theme/theme-sdk-v1.d.ts");
  const api = findNode(runtime, n => ts.isVariableDeclaration(n) && n.name.text === "api");
  const declaration = findNode(types, n => ts.isInterfaceDeclaration(n) && n.name.text === "ThemeSDK");
  const actual = inventory(api.initializer.properties);
  const declared = inventory(declaration.members);
  for (const name of new Set([...actual.keys(), ...declared.keys()])) {
    if (actual.get(name) !== declared.get(name)) errors.push(`Theme SDK signature mismatch: ${name}`);
  }
  const scopes = findNode(types, n => ts.isTypeAliasDeclaration(n) && n.name.text === "ThemeScope")
    .type.types.map(t => t.literal.text);
  const schema = JSON.parse(readFileSync(resolve(docs,"schemas/workspace-theme-v4.schema.json"),"utf8"));
  const deref = node => node.$ref ? schema.$defs[node.$ref.split("/").at(-1)] : node;
  const frontend = deref(schema.properties.frontend).properties;
  if (deref(frontend.sdk).const !== actual.get("version")) errors.push("Theme SDK and schema versions differ");
  const navigation = deref(deref(frontend.navigation).items).enum;
  if (scopes.toSorted().join() !== navigation.toSorted().join()) errors.push("ThemeScope differs from frontend.navigation");
  for (const [path, tokens] of guides) {
    const documented = new Set();
    for (const token of tokens) {
      // A table cell can abbreviate apps.list(), open(id), ... after its first qualified method.
      let namespace = "";
      for (const part of token.children ?? []) {
        if (part.type !== "code_inline") continue;
        if (navigation.includes(part.content)) documented.add(part.content);
        const match = /^(?:p\.|sdk\.)?(?:(\w+)\.)?(\w+)\(/.exec(part.content);
        if (!match) continue;
        const [, domain, method] = match;
        if (domain) namespace = domain + ".";
        documented.add(actual.has(method) ? method : namespace + method);
      }
    }
    for (const name of [...navigation, ...actual.keys()])
      if (name !== "version" && !documented.has(name)) errors.push(`${path}: missing theme API ${name}`);
  }

  const expected = await themeAuthorFiles();
  const zip = await yauzl.openPromise(resolve(docs, "examples/workspace-themes/author-kit.zip"));
  try {
    for await (const entry of zip.eachEntry()) {
      const source = expected.get(entry.fileName);
      if (source === undefined || entry.uncompressedSize !== Buffer.byteLength(source) ||
          await text(await zip.openReadStreamPromise(entry)) !== source)
        errors.push(`Outdated theme author kit: ${entry.fileName}. Run node scripts/package-theme.mjs --examples`);
      expected.delete(entry.fileName);
    }
  } finally { zip.close(); }
  for (const name of expected.keys()) errors.push(`Missing in theme author kit: ${name}`);
  return actual.size - 1;
}
