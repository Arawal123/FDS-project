import { chromium } from 'playwright';

const APP_URL = process.env.PERF_URL || 'http://127.0.0.1:5173';
const TIMEOUT_MS = Number(process.env.PERF_TIMEOUT_MS || 90000);
const DEBUG = String(process.env.PERF_DEBUG || '').toLowerCase() === 'true';

function logDebug(message) {
  if (DEBUG) {
    console.log(`[perf-benchmark] ${message}`);
  }
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) {
    return null;
  }
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

async function waitForDataReady(page) {
  await page.waitForSelector('.panel-right', { timeout: TIMEOUT_MS });
  await page.waitForFunction(
    () => !document.querySelector('.panel-error'),
    undefined,
    { timeout: TIMEOUT_MS }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.rank-list li button').length > 0,
    undefined,
    { timeout: TIMEOUT_MS }
  );
}

async function findInteractiveWardPoint(page, candidates) {
  for (const candidate of candidates) {
    await page.mouse.move(6, 6);
    await page.waitForTimeout(120);
    const start = await page.evaluate(() => performance.now());
    await page.mouse.move(candidate.x, candidate.y, { steps: 10 });
    try {
      await page.waitForFunction(
        () => {
          const tooltip = document.querySelector('.hover-tooltip');
          return Boolean(tooltip && tooltip.classList.contains('is-visible'));
        },
        undefined,
        { timeout: 2200 }
      );
      const latencyMs = await page.evaluate((value) => performance.now() - value, start);
      return { point: candidate, hoverLatencyMs: latencyMs };
    } catch {
      // Try next candidate.
    }
  }

  return null;
}

async function measureWardClickLatency(page, candidates) {
  for (const candidate of candidates) {
    try {
      const clickStart = await page.evaluate(() => performance.now());
      await page.mouse.click(candidate.x, candidate.y);
      await page.waitForSelector('.panel-pinned .tooltip-title', { timeout: 5000 });
      const latencyMs = await page.evaluate((value) => performance.now() - value, clickStart);
      return { point: candidate, clickLatencyMs: latencyMs };
    } catch {
      // Try next candidate.
    }
  }

  return null;
}

async function captureFrameStats(page, point) {
  await page.evaluate(() => {
    const samples = [];
    const durationMs = 3600;
    const startedAt = performance.now();
    let last = startedAt;

    window.__fpsProbe = { done: false, samples };

    const frame = (now) => {
      samples.push(now - last);
      last = now;

      if (now - startedAt < durationMs) {
        requestAnimationFrame(frame);
      } else {
        window.__fpsProbe.done = true;
      }
    };

    requestAnimationFrame(frame);
  });

  const { x, y } = point;

  await page.mouse.move(x - 120, y + 10);
  await page.mouse.down();
  await page.mouse.move(x + 120, y + 35, { steps: 24 });
  await page.mouse.move(x - 90, y - 25, { steps: 24 });
  await page.mouse.up();
  await page.waitForTimeout(100);

  await page.mouse.wheel(0, -700);
  await page.waitForTimeout(130);
  await page.mouse.wheel(0, 620);
  await page.waitForTimeout(140);

  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(x + 140, y + 20, { steps: 22 });
  await page.mouse.up();
  await page.keyboard.up('Shift');

  await page.waitForFunction(
    () => Boolean(window.__fpsProbe?.done),
    undefined,
    { timeout: TIMEOUT_MS }
  );

  return page.evaluate(() => {
    const raw = window.__fpsProbe?.samples || [];
    const samples = raw.filter((value) => value > 0 && value < 120);
    if (!samples.length) {
      return {
        sampleCount: 0,
        avgFrameMs: null,
        p95FrameMs: null,
        fps: null
      };
    }

    const sorted = [...samples].sort((a, b) => a - b);
    const sum = samples.reduce((acc, value) => acc + value, 0);
    const avgFrameMs = sum / samples.length;
    const p95FrameMs = sorted[Math.floor(sorted.length * 0.95)];

    return {
      sampleCount: samples.length,
      avgFrameMs,
      p95FrameMs,
      fps: 1000 / avgFrameMs
    };
  });
}

async function run() {
  logDebug('launch browser');
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 1600, height: 960 }
  });

  const wallStart = Date.now();
  logDebug(`goto ${APP_URL}`);
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
  const domContentLoadedWallMs = Date.now() - wallStart;

  logDebug('wait for data ready');
  await waitForDataReady(page);

  logDebug('capture data interactive');
  const dataInteractiveMs = await page.evaluate(async () => {
    const isDataReady = () => document.querySelectorAll('.rank-list li button').length > 0;
    if (!isDataReady()) {
      await new Promise((resolve) => {
        const check = () => {
          if (isDataReady()) {
            resolve();
            return;
          }
          setTimeout(check, 50);
        };
        check();
      });
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return performance.now();
  });

  logDebug('collect nav + paint');
  const navigationAndPaint = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = performance.getEntriesByType('paint');
    const resources = performance.getEntriesByType('resource')
      .filter((entry) => entry.name.includes('/api/geojson') || entry.name.includes('/api/insights'))
      .map((entry) => ({
        name: entry.name,
        startTime: entry.startTime,
        responseEnd: entry.responseEnd,
        duration: entry.duration
      }));

    const firstPaint = paints.find((entry) => entry.name === 'first-paint')?.startTime ?? null;
    const firstContentfulPaint = paints.find((entry) => entry.name === 'first-contentful-paint')?.startTime ?? null;

    return {
      responseEnd: nav ? nav.responseEnd : null,
      domContentLoaded: nav ? nav.domContentLoadedEventEnd : null,
      loadEventEnd: nav ? nav.loadEventEnd : null,
      firstPaint,
      firstContentfulPaint,
      apiResources: resources
    };
  });

  const viewport = page.viewportSize() || { width: 1600, height: 960 };
  const wardPointCandidates = [
    { x: Math.round(viewport.width * 0.37), y: Math.round(viewport.height * 0.50) },
    { x: Math.round(viewport.width * 0.31), y: Math.round(viewport.height * 0.58) },
    { x: Math.round(viewport.width * 0.43), y: Math.round(viewport.height * 0.44) },
    { x: Math.round(viewport.width * 0.26), y: Math.round(viewport.height * 0.52) },
    { x: Math.round(viewport.width * 0.48), y: Math.round(viewport.height * 0.58) }
  ];

  logDebug('find interactive hover point');
  const wardPointResult = await findInteractiveWardPoint(page, wardPointCandidates);
  let clickLatencyMs = null;
  let wardPoint = wardPointResult?.point || wardPointCandidates[0];
  let frameStats = { sampleCount: 0, avgFrameMs: null, p95FrameMs: null, fps: null };

  logDebug('measure click latency');
  const clickResult = await measureWardClickLatency(
    page,
    wardPointResult?.point ? [wardPointResult.point, ...wardPointCandidates] : wardPointCandidates
  );
  if (clickResult?.point) {
    wardPoint = clickResult.point;
    clickLatencyMs = clickResult.clickLatencyMs;
  }

  logDebug('capture frame stats');
  frameStats = await captureFrameStats(page, wardPoint);

  const result = {
    appUrl: APP_URL,
    coldStart: {
      domContentLoadedWallMs: round(domContentLoadedWallMs),
      firstPaintMs: round(navigationAndPaint.firstPaint),
      firstContentfulPaintMs: round(navigationAndPaint.firstContentfulPaint),
      domContentLoadedMs: round(navigationAndPaint.domContentLoaded),
      loadEventEndMs: round(navigationAndPaint.loadEventEnd),
      dataInteractiveApproxMs: round(dataInteractiveMs)
    },
    api: {
      geojsonResponseEndMs: round(
        navigationAndPaint.apiResources
          .filter((entry) => entry.name.includes('/api/geojson'))
          .reduce((max, entry) => Math.max(max, entry.responseEnd || 0), 0)
      ),
      insightsResponseEndMs: round(
        navigationAndPaint.apiResources
          .filter((entry) => entry.name.includes('/api/insights'))
          .reduce((max, entry) => Math.max(max, entry.responseEnd || 0), 0)
      )
    },
    interaction: {
      hoverLatencyMs: round(wardPointResult?.hoverLatencyMs),
      clickLatencyMs: round(clickLatencyMs)
    },
    frames: {
      sampleCount: frameStats.sampleCount,
      avgFrameMs: round(frameStats.avgFrameMs),
      p95FrameMs: round(frameStats.p95FrameMs),
      fpsApprox: round(frameStats.fps)
    }
  };

  await browser.close();
  logDebug('complete');
  console.log(JSON.stringify(result, null, 2));
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
