import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { compileDisplayCatalog, prepareDisplayCatalog, installedDisplayCatalog, displayIndexFile } from "../core/extension-display-catalog.ts";
import { displayText } from "./extension-display.ts";

test("extension display locales use specific then base language fallback", () => {
  const locales = {
    en: { name: "Files" },
    "zh-CN": { name: "文件" },
  };
  assert.equal(displayText(locales, "zh-CN", "name"), "文件");
  assert.equal(displayText(locales, "zh-TW", "name"), "Files");
  assert.equal(displayText(locales, "en-US", "name"), "Files");
});

test("directory index contains only published display fields, and removal or replacement invalidates the cache", t => {
  const root = mkdtempSync(join(tmpdir(),"pinory-display-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir = join(root,"pinory-locales"); mkdirSync(dir);
  const manifest={name:"Library",apps:[{id:"main"},{id:"notes",label:"Notes"}],mcp:{servers:{main:{}}}};
  const catalog=(language:string,display:object)=>writeFileSync(join(dir, language+".json"),JSON.stringify({
    language,sourceVersion:"1",messages:{button:"EXTENSION_PRIVATE_UI_TEXT"},display}));
  assert.throws(()=>compileDisplayCatalog(root,{}),/English/);
  catalog("en",{description:"Search documents",tools:{"main/lookup":"Look up"}});
  catalog("fr",{name:"Bibliothèque", apps:{notes:{name:"Carnet"}},tools:{"main/lookup":"Rechercher"}});
  catalog("fr-CA",{description:"Chercher"});
  prepareDisplayCatalog(root,manifest);
  const index=installedDisplayCatalog(root)!;
  assert.equal(displayText(index.package,"fr-CA","name"),"Bibliothèque");
  assert.equal(displayText(index.package,"fr-CA","description"),"Chercher");
  assert.equal(displayText(index.package,"de","description"),"Search documents");
  assert.equal(displayText(index.apps.notes,"fr-CA","name"),"Carnet");
  assert.equal(displayText(index.tools?.["main/lookup"],"fr-CA","name"),"Rechercher");
  assert.equal(displayText(index.tools?.["main/lookup"],"de","name"),"Look up");
  assert.equal(readFileSync(join(root,displayIndexFile),"utf8").includes("EXTENSION_PRIVATE_UI_TEXT"),false);
  catalog("fr",{apps:{unknown:{name:"typo"}}});
  assert.throws(()=>prepareDisplayCatalog(root,manifest),/Unknown App/);
  assert.equal(installedDisplayCatalog(root),index);
  catalog("fr",{name:"<b>unsafe</b>"}); assert.throws(()=>compileDisplayCatalog(root,manifest),/display.name/);
  catalog("fr",{name:"Livre"}); prepareDisplayCatalog(root,manifest);
  assert.equal(displayText(installedDisplayCatalog(root)?.package,"fr","name"),"Livre");
  rmSync(dir,{recursive:true}); prepareDisplayCatalog(root,manifest);
  assert.equal(installedDisplayCatalog(root),undefined);
});
