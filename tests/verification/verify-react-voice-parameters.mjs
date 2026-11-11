import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { createServer } from "vite";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { chromium } from "playwright";
import { verificationTemp, verificationBrowserExecutable, verificationReport } from "./context.mjs";

const repo = resolve(import.meta.dirname, "../..");
const directory = mkdtempSync(join(verificationTemp(), "pinory-react-voice-"));
const reportDir = process.argv[2] ? resolve(process.argv[2]) : verificationReport("react-voice-parameters");
mkdirSync(reportDir, { recursive: true });
const source = path => "/@fs/" + join(repo, path).replaceAll("\\", "/");
writeFileSync(join(directory, "index.html"), '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/main.tsx"></script></body></html>');
writeFileSync(join(directory, "main.tsx"), `
import React, {StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {VoiceControls} from '${source("app/ui/react/VoiceControls.tsx")}';
import {CapabilityParameterSettings} from '${source("app/ui/react/CapabilityParameterSettings.tsx")}';
import '${source("app/ui/styles.css")}';
function Fixture() {
 const [projectId,setProjectId]=useState('a'),[transcript,setTranscript]=useState(''),[configuration,setConfiguration]=useState(''),[dark,setDark]=useState(false);
 const [model,setModel]=useState({id:'krea-1',api:'krea-images',input:['text','image'],defaults:{quality:'high',nativeParameters:{styles:['blue']}}});
 return <main className={'app-shell'+(dark?' dark':'')} style={{display:'block',padding:20}}>
 <button onClick={()=>setProjectId('b')}>切换项目</button><button onClick={()=>setDark(value=>!value)}>切换主题</button>
 <VoiceControls projectId={projectId} sessionId="session" speechInputAvailable={true} speechOutputAvailable={true} canAutoSend={true} isStreaming={false} latestReplyId="" latestReplyText="" onTranscript={(text,mode)=>setTranscript(mode+':'+text)} onConfigure={setConfiguration}/>
 <output data-testid="transcript">{transcript}</output><output data-testid="configuration">{configuration}</output>
 <CapabilityParameterSettings model={model} kind="imageGeneration" onDefaultsChange={defaults=>setModel(previous=>({...previous,defaults}))}/>
 <output data-testid="defaults">{JSON.stringify(model.defaults)??'empty'}</output>
 </main>;
}
createRoot(document.querySelector('#root')).render(<StrictMode><Fixture/></StrictMode>);
`);

let server, browser;
const report = { passed: false, checks: [], errors: [], requests: [] };
try {
  server = await createServer({ configFile: false, root: directory, plugins: hostUiPlugins(), optimizeDeps: { noDiscovery: true, include: ["react", "react-dom/client"] }, server: { host: "127.0.0.1", port: 0, fs: { allow: [repo, directory] } }, logLevel: "error" });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const executablePath = verificationBrowserExecutable();
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  await context.addInitScript(() => {
    window.recordedTracks = [];
    const mediaDevices = { getUserMedia: async () => {
      const track = { stopped: false, stop() { this.stopped = true; } }; window.recordedTracks.push(track);
      return { getTracks: () => [track] };
    } };
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: mediaDevices });
    window.MediaRecorder = class extends EventTarget {
      static isTypeSupported() { return true; }
      state = "inactive"; mimeType = "audio/webm";
      start() { this.state = "recording"; }
      stop() { this.state = "inactive"; queueMicrotask(() => {
        this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob(["fixture recording"]) })); this.dispatchEvent(new Event("stop"));
      }); }
    };
  });
  await context.route("**/api/speech/transcribe?**", async route => {
    report.requests.push({ url: route.request().url(), method: route.request().method() });
    await route.fulfill({ status: 200, json: { text: "语音转写测试" } });
  });
  const page = await context.newPage();
  page.on("pageerror", error => report.errors.push(error.message));
  await page.goto(origin);
  const check = text => { report.checks.push(text); console.log("PASS", text); };
  await page.getByRole("button", { name: "开始语音输入", exact: true }).click();
  await page.getByRole("button", { name: "结束录音并转写", exact: true }).click();
  await page.getByTestId("transcript").filter({ hasText: "draft:语音转写测试" }).waitFor();
  assert.equal(report.requests.length, 1);
  assert.equal(await page.evaluate(() => window.recordedTracks.length), 1);
  assert.equal(await page.evaluate(() => window.recordedTracks[0].stopped), true);
  check("StrictMode manual recording submits one transcription and releases its microphone");
  await page.getByRole("button", { name: "开始语音输入", exact: true }).click();
  await page.getByRole("button", { name: "切换项目", exact: true }).click();
  await page.getByRole("button", { name: "开始语音输入", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.recordedTracks.every(track => track.stopped)), true);
  assert.equal(report.requests.length, 1);
  check("Switching projects discards the old recording without submitting it");

  await page.getByRole("button", { name: /^更多参数/ }).click();
  const colors = page.locator('[data-default-field="native.styles"]');
  await colors.fill('{"tone":');
  assert.equal(await colors.inputValue(), '{"tone":');
  assert.equal(await colors.evaluate(element => element.validity.valid), false);
  assert.deepEqual(JSON.parse(await page.getByTestId("defaults").textContent()).nativeParameters.styles, ["blue"]);
  await colors.fill('{"tone": "indigo"}');
  await page.waitForFunction(() => JSON.parse(document.querySelector('[data-testid="defaults"]').textContent).nativeParameters.styles.tone === "indigo");
  assert.equal(await colors.inputValue(), '{"tone": "indigo"}');
  await page.getByRole("button", { name: "切换主题", exact: true }).click();
  await page.getByRole("button", { name: "切换主题", exact: true }).click();
  assert.equal(await colors.inputValue(), '{"tone": "indigo"}');
  check("Incomplete JSON stays editable; valid values publish without rewriting the draft or mutating props");
  await page.getByRole("button", { name: "清空默认参数", exact: true }).click();
  await page.getByTestId("defaults").filter({ hasText: "empty" }).waitFor();
  assert.equal(await page.locator('[data-default-field="native.styles"]').inputValue(), "");
  check("Clearing defaults updates every parameter control and removes saved unsupported fields");
  await page.screenshot({ path: join(reportDir, "desktop-light.png") });
  await page.getByRole("button", { name: "切换主题", exact: true }).click();
  await page.screenshot({ path: join(reportDir, "desktop-dark.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(reportDir, "mobile-dark.png") });
  assert.equal(report.errors.length, 0, JSON.stringify(report.errors));
  report.passed = true;
} finally {
  await browser?.close(); await server?.close();
  writeFileSync(join(reportDir, "report.json"), JSON.stringify(report, null, 2));
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
}
