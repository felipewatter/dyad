import { tmpdir } from "node:os";
import { test, expect, _electron } from "@playwright/test";
import { findLatestBuild, parseElectronApp } from "electron-playwright-helpers";
import { access, readFile, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

test("packaged native dependencies work in the target Electron runtime", async () => {
  test.skip(
    process.env.DYAD_E2E_ELECTRON_QUALIFICATION !== "1",
    "Requires the hydrated Electron runtime from the qualification job",
  );
  const build = parseElectronApp(findLatestBuild());
  const manifest = JSON.parse(await readFile("package.json", "utf8"));
  if (process.platform === "win32") {
    await access(
      path.join(
        path.dirname(build.executable),
        `${path.basename(build.executable, ".exe")}_wer.dll`,
      ),
    );
  }
  const application = await _electron.launch({
    args: [
      path.resolve("e2e-tests/helpers/packaged-native-probe.cjs"),
      build.resourcesDir,
    ],
  });
  try {
    const result = await application.evaluate(
      () => (globalThis as any).packagedNativeProbe,
    );
    expect(result).toEqual({
      electron: manifest.devDependencies.electron,
      arch: build.arch,
    });
  } finally {
    await application.close();
  }
});

test("Linux preview relays initial load and navigation from a packaged shim", async () => {
  test.skip(
    process.platform !== "linux" ||
      process.env.DYAD_E2E_ELECTRON_QUALIFICATION !== "1",
    "Linux release qualification only",
  );
  const build = parseElectronApp(findLatestBuild());
  const root = await mkdtemp(path.join(tmpdir(), "dyad-linux-preview-"));
  try {
    for (const phase of ["create", "reopen"]) {
      const application = await _electron.launch({
        args: [
          ...(!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
            ? ["--ozone-platform=headless", "--disable-gpu"]
            : []),
          path.resolve("e2e-tests/helpers/linux-preview-probe.cjs"),
          build.resourcesDir,
          root,
          phase,
        ],
        timeout: 20000,
      });
      try {
        const page = await application.firstWindow({ timeout: 15000 });
        await expect(page.locator("output")).toHaveText("ready");
        await page
          .frameLocator("iframe")
          .getByRole("button", { name: "Next" })
          .dispatchEvent("click");
        await expect(page.locator("output")).toHaveText("navigated");
        await page.reload();
        await expect(page.locator("output")).toHaveText("ready");
      } finally {
        await application.close();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
