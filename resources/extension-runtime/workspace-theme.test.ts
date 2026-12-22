import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { builtinWorkspaceThemes, resolveWorkspaceThemeVariant } from "../../app/shared/workspace-presentation.ts";
import { parseWorkspaceTheme, validateWorkspaceTheme, workspaceThemeAllowsPreferences, workspaceThemeAssetPaths,
  workspaceThemeFileLimit, workspaceThemeAssetLimit, workspaceThemePreviewLimit, workspaceThemeJsonSchema,
  workspaceThemePreferencesSchema, workspaceThemeName, themeSourceText } from "./workspace-theme.ts";
import { workspaceThemeTranslator } from "./workspace-theme-text.ts";
import { readWorkspaceThemeArchive } from "./workspace-theme-archive.ts";
import { WorkspaceThemeValidationError } from "./workspace-theme-validation.ts";
import { pngChunk, wallpaperPng, themeZip, pageZip, pageFiles, testFrontend } from "../../tests/fixtures/workspace-theme.ts";
const sample={format:"pinory-workspace-theme",schemaVersion:4,id:"demo",name:"Example",frontend:testFrontend};

test("schema, shipped pages and the three published archives use the same SDK",async()=>{
  const docs=new URL("../../docs/public/",import.meta.url);
  assert.deepEqual(JSON.parse(readFileSync(new URL("schemas/workspace-theme-v4.schema.json",docs),"utf8")),workspaceThemeJsonSchema());
  for(const [id,theme] of Object.entries(builtinWorkspaceThemes)){
    assert.deepEqual(validateWorkspaceTheme(theme),theme);
    for(const path of workspaceThemeAssetPaths(theme)){
      const bytes=readFileSync(new URL(`../themes/${id}/${path}`,import.meta.url));
      if(!path.endsWith(".png"))themeSourceText(path,bytes);
    }
  }
  for(const folder of ["desktop","workbench","cards"]){
    const root=new URL(`examples/workspace-themes/${folder}/`,docs);
    const {theme,assets}=await readWorkspaceThemeArchive(readFileSync(new URL(`../${folder}.zip`,root)));
    const manifest=JSON.parse(readFileSync(new URL("theme.json",root),"utf8"));
    assert.deepEqual({...theme,localization:{defaultLanguage:theme.localization?.defaultLanguage}},manifest);
    for(const [path,bytes] of assets){
      const source=readFileSync(new URL(path,root));
      assert.deepEqual(bytes,path.endsWith(".png") ? source : Buffer.from(source.toString("utf8").replaceAll("\r\n","\n")));
    }
    assert.equal(theme.frontend.sdk,1);
    assert.notEqual(workspaceThemeName(theme,"zh-CN"),workspaceThemeName(theme,"en"));
  }
});
test("malformed archives do not disguise host I/O failures",async()=>{
  await assert.rejects(readWorkspaceThemeArchive(Buffer.from("not a ZIP")),WorkspaceThemeValidationError);
  assert.throws(()=>parseWorkspaceTheme("{"),WorkspaceThemeValidationError);
  assert.throws(()=>parseWorkspaceTheme(" ".repeat(workspaceThemeFileLimit+1)),/48 KiB/);
  await assert.rejects(readWorkspaceThemeArchive("/pinory-test-missing-theme.zip"),
    error=>(error as NodeJS.ErrnoException).code==="ENOENT"&&!(error instanceof WorkspaceThemeValidationError));
});
test("only one page contract, no host templates, URLs, arbitrary files or ambiguous state",async()=>{
  for(const frontend of [undefined,{...testFrontend,sdk:2},{...testFrontend,state:["a","a"]},
    {...testFrontend,state:["__proto__"]},{...testFrontend,images:["assets/a.png","assets/a.png"]},
    ...["../run.js","node_modules/a.js","a/../../b.js","https://example.com/a.js","a.js?v=1","inline.ts","/a.js","locales/a.js"].map(script=>({...testFrontend,script}))])
    assert.throws(()=>validateWorkspaceTheme({...sample,frontend}),/frontend/);
  assert.throws(()=>validateWorkspaceTheme({...sample,wide:{layout:{windows:true}}}),/layout/);
  await assert.rejects(readWorkspaceThemeArchive(await themeZip(sample)),/缺少资源/);
  await assert.rejects(readWorkspaceThemeArchive(await pageZip(sample,[["extra.js",Buffer.from("1")]])),/未声明/);
  await assert.rejects(readWorkspaceThemeArchive(await pageZip(sample,[["MAIN.js",Buffer.from("1")]])),/不安全或重复/);
  for(const [file,content] of [["main.js",Buffer.from([255])],["main.js",Buffer.from(" \n")],
    ["main.js",Buffer.from("fetch('https://example.invalid')")],["index.html",Buffer.from("<script>bad()</script>")],
    ["index.html",Buffer.from('<img src="//example.invalid">')]] as const){
    const files=pageFiles();
    files.find(([name])=>file===name)![1]=content;
    await assert.rejects(readWorkspaceThemeArchive(await themeZip(sample,files)),WorkspaceThemeValidationError);
  }
  for(const css of ["@import 'a';","body{background:url(https://example.invalid)}"])
    assert.throws(()=>themeSourceText("theme.css",Buffer.from(css)),/offline/);
});
test("localization resolves per key, without embedding translations or changing identity",()=>{
  const theme=validateWorkspaceTheme({...sample,name:{$text:"title"},
    localization:{defaultLanguage:"en",catalogs:{en:{title:"Desk",close:"Close"},de:{title:"Tisch"}}}});
  assert.equal(workspaceThemeName(theme,"de-AT"),"Tisch");
  assert.equal(workspaceThemeTranslator(theme.localization,"de")({$text:"close"}),"Close");
  assert.equal(workspaceThemeName(theme,"ja"),"Desk");
  assert.throws(()=>validateWorkspaceTheme({...theme,name:{$text:"absent"}}),/未定义/);
  assert.throws(()=>parseWorkspaceTheme(JSON.stringify(theme)),/locales/);
});
test("display options are scoped to screen and palette; both builtins share brand colors",()=>{
  const {standard,desktop}=builtinWorkspaceThemes;
  assert.equal(workspaceThemeName(standard),"Pinory Default");
  assert.equal(workspaceThemeName(standard,"zh-CN"),"pinory默认");
  assert.deepEqual(standard.palettes,desktop.palettes);
  for(const narrow of [true,false]){
    const variant=resolveWorkspaceThemeVariant(standard,narrow,{palette:"graphite"});
    assert.equal(variant.mode,"dark");
    assert.deepEqual(variant.colors,resolveWorkspaceThemeVariant(desktop,narrow,{palette:"graphite"}).colors);
  }
  const choice={"icon-size":"large"};
  assert.equal(workspaceThemeAllowsPreferences(desktop,{layout:{wide:choice}}),true);
  assert.equal(workspaceThemeAllowsPreferences(desktop,{layout:{narrow:choice}}),false);
  assert.equal(workspaceThemeAllowsPreferences(standard,{wallpaper:"tidal"}),false);
  assert.equal(workspaceThemePreferencesSchema.safeParse({backgroundColor:"url(https://example.com)"}).success,false);
  assert.equal(resolveWorkspaceThemeVariant(desktop,false,{wallpaper:null}).wallpaper,undefined);
});
test("preview and wallpaper validation checks declarations, size, dimensions, compression and integrity",async()=>{
  const path="assets/field.png",png=wallpaperPng([46,97,104]);
  for(const preview of [false,true]){
    const theme={...sample,...preview?{previews:{wide:path}}:{wide:{wallpaper:path},narrow:{wallpaper:path}}};
    const read=async(bytes:Buffer)=>readWorkspaceThemeArchive(await pageZip(theme,[[path,bytes]]));
    assert.deepEqual((await read(png)).assets.get(path),png);
    await assert.rejects(read(Buffer.alloc((preview?workspaceThemePreviewLimit:workspaceThemeAssetLimit)+1)),/过大/);
    await assert.rejects(read(Buffer.from("<svg/>")),/静态 PNG/);
    await assert.rejects(read(png.subarray(0,-1)),/静态 PNG/);
    await assert.rejects(read(Buffer.concat([png.subarray(0,33),pngChunk("IDAT",Buffer.from("invalid")),png.subarray(-12)])),/静态 PNG/);
    const oversized=Buffer.from(png.subarray(16,29));
    oversized.writeUInt32BE(4097);
    await assert.rejects(read(Buffer.concat([png.subarray(0,8),pngChunk("IHDR",oversized),png.subarray(33)])),/尺寸超限/);
    for(const unsafe of ["https://host/image.png","assets/../secret.png","assets/badge.svg","assets/CON.png"])
      assert.throws(()=>validateWorkspaceTheme({...theme,wide:{wallpaper:unsafe}}));
  }
});
