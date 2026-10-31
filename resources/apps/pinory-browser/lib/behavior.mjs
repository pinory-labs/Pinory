import { evaluate } from "./cdp.mjs";
import { randomInt, sleep } from "./timing.mjs";

const challengeExpression = String.raw`(() => {
  const visible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 2 || rect.height <= 2) return false;
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight) return false;
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      if (Number(style.opacity || 1) <= 0.01 || node.getAttribute('aria-hidden') === 'true') return false;
    }
    return true;
  };
  const selectors = [
    'iframe[src*="recaptcha" i]', 'iframe[src*="hcaptcha" i]', 'iframe[src*="challenge" i]',
    'iframe[id*="captcha" i]', '[id*="captcha" i] iframe', '[class*="captcha" i] iframe',
    'canvas[id*="captcha" i]', 'canvas[class*="captcha" i]',
    'img[id*="captcha" i]', 'img[class*="captcha" i]', 'input[name*="captcha" i]',
    '[data-sitekey]', '.geetest_holder', '.geetest_panel'
  ];
  const matchedSelectors = selectors.filter((selector) => {
    try { return [...document.querySelectorAll(selector)].some(visible); } catch { return false; }
  });
  const selectorEvidence = matchedSelectors.map((selector) => ({selector, visible:true}));
  const title = String(document.title || '').trim();
  const text = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 12000);
  const haystack = (title + ' ' + text).toLowerCase();
  const url = location.href;
  const phrases = [
    'verify you are human', 'are you a robot', 'security verification', 'complete the captcha',
    'unusual traffic', 'access denied', 'account verification', 'device verification',
    '请完成验证', '安全验证', '人机验证', '滑动验证', '访问过于频繁', '操作过于频繁',
    '账号异常', '设备验证', '网络环境存在风险', '请拖动滑块'
  ];
  const matchedPhrases = phrases.filter((phrase) => haystack.includes(phrase));
  const urlMatched = /(?:captcha|challenge|security-check|verify-human|device-verification)/i.test(url);
  const shortPage = text.length > 0 && text.length < 6000;
  let strength = null;
  if (matchedSelectors.length > 0 || (urlMatched && matchedPhrases.length > 0) || matchedPhrases.length >= 2) strength = 'strong';
  else if (urlMatched || (shortPage && matchedPhrases.length > 0)) strength = 'medium';
  else if (matchedPhrases.length > 0) strength = 'weak';
  return strength ? { detected:true, strength, url, title, selectors: matchedSelectors, selectorEvidence, phrases: matchedPhrases, urlMatched, shortPage } : null;
})()`;

const settleExpression = String.raw`(async () => {
  const timeoutMs = __TIMEOUT__;
  const quietMs = __QUIET__;
  const started = performance.now();
  let lastMutation = performance.now();
  let stableSamples = 0;
  let previous = '';
  const observer = new MutationObserver(() => { lastMutation = performance.now(); stableSamples = 0; });
  if (document.documentElement) observer.observe(document.documentElement, {subtree: true, childList: true, attributes: true, characterData: true});
  try {
    while (performance.now() - started < timeoutMs) {
      const body = document.body;
      const sample = [
        document.readyState,
        body?.scrollHeight || 0,
        body?.scrollWidth || 0,
        body?.getElementsByTagName('*').length || 0,
        performance.getEntriesByType('resource').length
      ].join(':');
      if (sample === previous) stableSamples += 1;
      else stableSamples = 0;
      previous = sample;
      const ready = document.readyState === 'interactive' || document.readyState === 'complete';
      if (ready && stableSamples >= 3 && performance.now() - lastMutation >= quietMs) {
        return { settled: true, elapsed: Math.round(performance.now() - started), readyState: document.readyState };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { settled: false, elapsed: Math.round(performance.now() - started), readyState: document.readyState };
  } finally {
    observer.disconnect();
  }
})()`;

export async function detectChallenge(connection) {
  try {
    return await evaluate(connection, challengeExpression);
  } catch (error) {
    if (error?.code === "BROWSER_PAGE_CRASHED") throw error;
    return null;
  }
}

export async function assertNoChallenge(connection) {
  const challenge = await detectChallenge(connection);
  if (!challenge || challenge.strength === "weak") return challenge;
  const evidence = [...(challenge.phrases ?? []), ...(challenge.selectors ?? [])].slice(0, 3).join(", ");
  const error = new Error(`browser ${challenge.strength} challenge evidence detected; automation stopped${evidence ? `: ${evidence}` : ""}`);
  error.code = "BROWSER_CHALLENGE";
  error.challenge = challenge;
  throw error;
}

export async function waitForPageSettled(connection, { timeoutMs = 5000, quietMs = 350 } = {}) {
  const timeout = Math.max(500, Math.min(15000, Number(timeoutMs) || 5000));
  const quiet = Math.max(100, Math.min(1500, Number(quietMs) || 350));
  const expression = settleExpression.replace("__TIMEOUT__", String(timeout)).replace("__QUIET__", String(quiet));
  try {
    return await evaluate(connection, expression);
  } catch (error) {
    if (error?.code === "BROWSER_PAGE_CRASHED") throw error;
    return { settled: false, elapsed: 0, readyState: "unknown" };
  }
}

export async function taskAwarePause(connection, kind = "interaction") {
  let metrics = { visibleCharacters: 0, controls: 0 };
  try {
    metrics = await evaluate(connection, `(() => {
      const text = String(document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
      const controls = document.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="link"]').length;
      return { visibleCharacters: Math.min(text.length, 20000), controls };
    })()`);
  } catch (error) {
    if (error?.code === "BROWSER_PAGE_CRASHED") throw error;
    // Use the bounded fallback below.
  }
  const characters = Number(metrics?.visibleCharacters) || 0;
  const controls = Number(metrics?.controls) || 0;
  const ranges = {
    navigation: [350, 1100],
    click: [180, 650],
    scroll: [300, 1000],
    input: [80, 280],
    interaction: [150, 500]
  };
  const [min, max] = ranges[kind] ?? ranges.interaction;
  const contentFactor = Math.min(700, Math.round(characters / 45));
  const controlFactor = Math.min(180, controls * 2);
  const duration = Math.min(max, min + contentFactor + controlFactor + randomInt(0, Math.max(20, Math.round((max - min) * 0.25))));
  await sleep(duration);
  return duration;
}

export async function focusPage(connection) {
  try { await connection.send("Page.bringToFront"); } catch { /* Best effort. */ }
}
