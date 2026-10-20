// Verify platform scroll boundaries in a real sandbox, without an App SDK.
import assert from "node:assert/strict";
import { chromium, devices, webkit } from "playwright";
import { renderAppResource } from "../../app/shared/app-resource.ts";

const style = `<style>
  body { margin: 0; }
  #outer { height: 280px; overflow: auto; }
  #inner { height: 160px; overflow: auto; background: #def; }
  #horizontal { height: 80px; width: 300px; overflow: auto; }
  textarea { display: block; width: 260px; height: 60px; }
  canvas { width: 30px; height: 30px; touch-action: none; }
</style>`;
const body = `<div id="outer"><div id="inner"><div style="height: 1000px">Scrollable list</div></div><div style="height: 1000px">Outer content</div></div>
<div id="horizontal"><div style="width: 1200px; height: 40px">Horizontal content</div></div>
<textarea aria-label="Notes"></textarea><canvas></canvas><div id="dynamic"></div><div style="height: 1200px"></div>`;

async function verify(browser, options, label, wheel = true) {
  const context = await browser.newContext(options);
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    // Both complete documents and headless resources use the production wrapper.
    for (const fullDocument of [true, false]) {
      await page.setContent('<style>html,body{height:100%;margin:0;overflow:hidden;overscroll-behavior:none}iframe{position:absolute;inset:0;width:100%;height:100%;border:0}</style><iframe sandbox="allow-scripts allow-forms allow-downloads"></iframe>');
      const html = fullDocument ? `<!doctype html><html><head>${style}</head><body>${body}</body></html>` : `${style}${body}`;
      await page.locator("iframe").evaluate((iframe, srcdoc) => { iframe.srcdoc = srcdoc; }, renderAppResource(html, "http://127.0.0.1/assets/scroll/index.html"));
      const frame = page.frameLocator("iframe"), inner = frame.locator("#inner"), outer = frame.locator("#outer");
      await inner.waitFor();
      const boundarySupported = await inner.evaluate(() => CSS.supports("overscroll-behavior", "none"));
      if (!boundarySupported) console.log(`SKIP ${label}: this browser build does not support overscroll-behavior; boundary behavior cannot be verified`);
      const scroll = async (locator, x, y) => {
        if (wheel) {
          await locator.hover();
          await page.mouse.wheel(x, y);
        } else {
          // Playwright cannot dispatch wheel or swipe gestures on mobile WebKit.
          await locator.evaluate((element, [x, y]) => element.scrollBy(x, y), [x, y]);
        }
        await page.waitForTimeout(350);
      };
      await inner.evaluate(element => { element.scrollTop = element.scrollHeight; });
      if (wheel && boundarySupported) {
        await scroll(inner, 0, 180);
        const boundary = await outer.evaluate(element => element.scrollTop);
        console.log(`${label} (${fullDocument ? "document" : "fragment"}) nested boundary: outer scrollTop=${boundary}`);
        assert.equal(boundary, 0, "reaching an inner scroll boundary must not move the surrounding page");
      }

      const previous = await inner.evaluate(element => element.scrollTop);
      await scroll(inner, 0, -120);
      assert.ok(await inner.evaluate((element, previous) => element.scrollTop < previous, previous), "the list must still scroll within its bounds");
      assert.equal(await outer.evaluate(element => element.scrollTop), 0);

      const horizontal = frame.locator("#horizontal");
      await scroll(horizontal, 180, 0);
      assert.ok(await horizontal.evaluate(element => element.scrollLeft > 0), "horizontal scrolling must still work");

      const notes = frame.getByRole("textbox", { name: "Notes" });
      await notes.fill(Array.from({ length: 40 }, (_, index) => `Line ${index}`).join("\n"));
      await notes.evaluate(element => { element.scrollTop = 0; element.blur(); });
      await scroll(notes, 0, 120);
      assert.ok(await notes.evaluate(element => element.scrollTop > 0), "textareas must retain normal scrolling and editing");

      await frame.locator("#dynamic").evaluate(element => {
        element.style.cssText = "height:80px;overflow:auto";
        element.innerHTML = '<div style="height:600px">Loaded later</div>';
      });
      const policies = await frame.locator("body").evaluate(() => Object.fromEntries(
        ["html", "body", "#outer", "#inner", "#horizontal", "textarea", "#dynamic"].map(selector => {
          const computed = getComputedStyle(document.querySelector(selector));
          return [selector, { boundary: computed.overscrollBehavior, touch: computed.touchAction }];
        })
      ));
      for (const [selector, policy] of Object.entries(policies)) {
        if (boundarySupported) assert.equal(policy.boundary, "none", `${selector} must receive the platform scroll boundary`);
        assert.equal(policy.touch, "auto", `${selector} must retain default touch scrolling and zoom gestures`);
      }
      assert.equal(await frame.locator("canvas").evaluate(element => getComputedStyle(element).touchAction), "none", "App-specific canvas gestures remain in App control");
      await frame.locator("body").evaluate(() => window.scrollTo(0, 100));
      assert.ok(await frame.locator("body").evaluate(() => window.scrollY > 0), "document scrolling must not be disabled");
      assert.deepEqual(errors, []);
      console.log(`PASS ${label}: ${fullDocument ? "document" : "fragment"} ${boundarySupported ? "boundary styles, " : ""}lists, horizontal scroll, textareas and dynamic content (${wheel ? "wheel input" : "programmatic scroll only"})`);
    }
  } finally { await context.close(); }
}

const chrome = await chromium.launch({ headless: true, ...(process.env.PINORY_BROWSER_QA_EXECUTABLE ? { executablePath: process.env.PINORY_BROWSER_QA_EXECUTABLE } : {}) });
try {
  await verify(chrome, { viewport: { width: 960, height: 844 } }, "Chromium desktop");
  await verify(chrome, devices["iPhone 13"], "Chromium mobile");
} finally { await chrome.close(); }
const safari = await webkit.launch({ headless: true });
try {
  await verify(safari, { viewport: { width: 960, height: 844 } }, "WebKit desktop");
  await verify(safari, devices["iPhone 13"], "WebKit mobile", false);
}
finally { await safari.close(); }
