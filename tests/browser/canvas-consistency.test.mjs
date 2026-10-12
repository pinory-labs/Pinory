import test from "node:test";
import assert from "node:assert/strict";
import { summarizeCanvasRuns } from "../../resources/extensions/pinory-browser/lib/canvas-consistency.mjs";

function sample(hash = "same") {
  return {
    imageDataHash: hash,
    dataUrlBytesHash: `png-${hash}`,
    blobBytesHash: `png-${hash}`,
    reconstructedPngHash: `png-${hash}`,
    reconstructedImageDataHash: hash,
    pngApisAgree: true,
    reconstructionAgrees: true,
    metrics: { width: 10, actualBoundingBoxLeft: 1, actualBoundingBoxRight: 9, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
  };
}

function offscreenSample(hash = "same") {
  return { ...sample(hash), dataUrlBytesHash: null };
}

test("Canvas summary distinguishes stable and changing outputs", () => {
  const stableLoad = {
    main: [sample(), sample(), sample()],
    iframe: sample(),
    offscreen: offscreenSample(),
    worker: offscreenSample()
  };
  const stable = summarizeCanvasRuns([
    { restart: 0, loads: [structuredClone(stableLoad), structuredClone(stableLoad)] },
    { restart: 1, loads: [structuredClone(stableLoad), structuredClone(stableLoad)] }
  ]);
  assert.deepEqual({
    withinDocumentStable: stable.withinDocumentStable,
    reloadStable: stable.reloadStable,
    restartStable: stable.restartStable,
    pngApisAgree: stable.pngApisAgree,
    reconstructionAgrees: stable.reconstructionAgrees,
    textMetricsPlausible: stable.textMetricsPlausible,
    iframeMatchesMain: stable.iframeMatchesMain,
    offscreenMatchesMainPixels: stable.offscreenMatchesMainPixels,
    workerMatchesOffscreen: stable.workerMatchesOffscreen
  }, {
    withinDocumentStable: true,
    reloadStable: true,
    restartStable: true,
    pngApisAgree: true,
    reconstructionAgrees: true,
    textMetricsPlausible: true,
    iframeMatchesMain: true,
    offscreenMatchesMainPixels: true,
    workerMatchesOffscreen: true
  });

  const changedLoad = structuredClone(stableLoad);
  changedLoad.main[1] = sample("changed");
  const changed = summarizeCanvasRuns([{ restart: 0, loads: [stableLoad, changedLoad] }]);
  assert.equal(changed.withinDocumentStable, false);
  assert.equal(changed.reloadStable, true);
});
