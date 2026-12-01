import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

/** Load the distributed entry from a nested URL on an unrelated host page. */
export default async function run({ frame, page, workspaceRoot }) {
  const original = frame.url();
  const errors = [],
    missing = [];
  const onError = (error) => errors.push(error.message);
  page.on("pageerror", onError);
  const prefix = "/embedded-studio/";
  const hostUrl = new URL("/component-host-check", original).href;
  const assetPattern = "**/embedded-studio/**";
  const serve = async (route) => {
    const pathname = decodeURIComponent(
      new URL(route.request().url()).pathname,
    ).slice(prefix.length);
    const filename = path.resolve(workspaceRoot, "dist", pathname);
    if (!filename.startsWith(path.resolve(workspaceRoot, "dist") + path.sep))
      return route.fulfill({ status: 404 });
    try {
      const body = await readFile(filename);
      const type = filename.endsWith(".js")
        ? "text/javascript"
        : filename.endsWith(".wasm")
          ? "application/wasm"
          : filename.endsWith(".uikitml")
            ? "text/plain"
            : "application/octet-stream";
      await route.fulfill({ body, contentType: type });
    } catch {
      missing.push(pathname);
      await route.fulfill({ status: 404 });
    }
  };
  await page.route(assetPattern, serve);
  await page.route(hostUrl, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head><style>body{margin:30px}button{display:none}#host-control{display:block}</style></head><body><button id="host-control">Host button</button><xr-daw style="width:1000px;height:800px"></xr-daw><script type="module" src="/embedded-studio/xr-daw.js"></script></body></html>`,
    }),
  );
  try {
    await frame.goto(hostUrl, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    await frame.waitForFunction(
      () =>
        document.querySelector("xr-daw")?.shadowRoot?.querySelector("#status")
          ?.textContent === "Ready",
      null,
      { timeout: 60000 },
    );
    const result = await frame.evaluate(async () => {
      const api = await import("/embedded-studio/xr-daw.js");
      const studio = document.querySelector("xr-daw");
      await studio.ready;
      const button = studio.shadowRoot.querySelector("#play");
      const rect = studio.shadowRoot
        .querySelector("canvas")
        .getBoundingClientRect();
      const received = [];
      studio.input.addEventListener(api.INPUT_EVENT, (event) =>
        received.push(event.command),
      );
      return {
        exports: [
          typeof api.XrDawElement,
          typeof api.musicalCommand,
          api.INPUT_EVENT,
          api.OUTPUT_EVENT,
        ],
        width: rect.width,
        height: rect.height,
        isolated: getComputedStyle(button).display !== "none",
        hostButton: getComputedStyle(document.querySelector("#host-control"))
          .display,
        version: studio.project.version,
      };
    });
    assert.deepEqual(result, {
      exports: ["function", "function", "inputEvent", "outputEvent"],
      width: 1000,
      height: 800,
      isolated: true,
      hostButton: "block",
      version: 1,
    });
    // Dynamic worklet and demo URLs must resolve against the distribution, not the host page.
    await frame.locator("#play").click();
    await frame.waitForFunction(
      () =>
        document
          .querySelector("xr-daw")
          .shadowRoot.querySelector("#play")
          .getAttribute("aria-label") === "Pause",
    );
    await frame.locator("#stop").click();
    await frame.locator("#project-menu > summary").click();
    await frame.locator("#preset").click();
    await frame.waitForFunction(
      () => document.querySelector("xr-daw").project.name === "Stories",
    );
    assert.deepEqual(missing, []);
    assert.deepEqual(errors, []);
    return {
      distributionEntry: true,
      namedExports: true,
      nestedAssetUrls: true,
      stylesIsolated: true,
      playback: true,
      demoImport: true,
    };
  } finally {
    page.off("pageerror", onError);
    await frame.goto(original, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    await frame.waitForFunction(
      () =>
        document
          .querySelector("xr-daw")
          ?.shadowRoot?.querySelector("#status")
          ?.textContent.includes("Ready"),
      null,
      { timeout: 60000 },
    );
    await page.unroute(assetPattern, serve);
    await page.unroute(hostUrl);
  }
}
