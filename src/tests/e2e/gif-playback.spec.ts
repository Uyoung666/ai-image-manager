import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect } from "@playwright/test";
import sharp from "sharp";
import { waitForHomeWindow } from "./helpers/home-window";
import { createTestRuntime, launchTestApp, test } from "./helpers/test-runtime";

const GIF_BADGE = /^GIF/;

test("GIF card preview and controlled lightbox fit the window size matrix", async () => {
  test.setTimeout(120_000);
  const root = createTestRuntime("gif-playback");
  const folder = path.join(root, "images");
  const parent = path.join(root, "library");
  const movedFolder = path.join(parent, "images");
  const profile = path.join(root, "profile");
  fs.mkdirSync(folder);
  fs.mkdirSync(parent);
  const side = 32;
  const data = Buffer.alloc(side ** 2 * 3 * 2);
  for (let pixel = 0; pixel < side ** 2; pixel++) {
    data[pixel * 3] = 255;
    data[(side ** 2 + pixel) * 3 + 2] = 255;
  }
  const gif = await sharp(data, {
    raw: { width: side, height: side * 2, channels: 3, pageHeight: side },
  })
    .gif({ delay: [300, 700], loop: 0 })
    .toBuffer();
  fs.writeFileSync(path.join(folder, "rain.gif"), gif);
  fs.writeFileSync(path.join(folder, "waves.gif"), gif);
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = process.env;
  const app = await launchTestApp(root, {
    executablePath: process.env.AIM_E2E_EXECUTABLE,
    args: [
      "--e2e",
      "--lang=zh-CN",
      process.env.AIM_E2E_APP_PATH ?? path.resolve("."),
    ],
    env: {
      ...env,
      CI: "e2e",
      AI_IMAGE_MANAGER_E2E_USER_DATA_DIR: profile,
      AI_IMAGE_MANAGER_USER_DATA_DIR: profile,
    },
  });
  try {
    const page = await waitForHomeWindow(app);
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [target],
      });
    }, parent);
    await page
      .getByRole("button", { name: "添加文件夹", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("treeitem", { name: parent, exact: true })
    ).toBeVisible();
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [target],
      });
    }, folder);
    await page
      .getByRole("button", { name: "添加文件夹", exact: true })
      .first()
      .click();
    const cards = page.locator('main [data-photo-id][role="option"]');
    await expect(cards).toHaveCount(2, { timeout: 60_000 });
    const original = page.getByRole("treeitem", { name: folder, exact: true });
    await original.click();
    const ids = await cards.evaluateAll((items) =>
      items.map((item) => item.getAttribute("data-photo-id"))
    );
    const folderId = await original.getAttribute("data-folder-id");
    const db = new DatabaseSync(
      path.join(profile, "data", "ai-image-manager.db"),
      { readOnly: true }
    );
    try {
      await expect
        .poll(
          () =>
            db
              .prepare(
                "SELECT count(*) AS count FROM photos WHERE source_hash IS NOT NULL AND source_hash_file_revision=file_revision"
              )
              .get()?.count,
          { timeout: 30_000 }
        )
        .toBe(2);
      fs.renameSync(folder, movedFolder);
      await expect(
        page.getByRole("treeitem", { name: movedFolder, exact: true })
      ).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
      await expect(original).toHaveCount(0);
      await expect(
        page.getByRole("treeitem", { name: movedFolder, exact: true })
      ).toHaveAttribute("data-folder-id", folderId ?? "");
      await expect
        .poll(
          () =>
            db
              .prepare(
                "SELECT count(*) AS count FROM photos WHERE deleted_at IS NULL"
              )
              .get()?.count
        )
        .toBe(2);
      await expect
        .poll(() =>
          cards.evaluateAll((items) =>
            items.map((item) => item.getAttribute("data-photo-id"))
          )
        )
        .toEqual(ids);
      await expect(cards.getByText("来源离线", { exact: true })).toHaveCount(0);
    } finally {
      db.close();
    }
    await expect(cards.first().getByText(GIF_BADGE)).toBeVisible();
    const hoverImage = cards.locator('img[aria-hidden="true"][src*="/image?"]');
    await expect(hoverImage).toHaveCount(0);
    await cards.nth(0).hover();
    await expect(hoverImage).toHaveCount(1);
    await cards.nth(1).hover();
    await expect(
      cards.nth(0).locator('img[aria-hidden="true"][src*="/image?"]')
    ).toHaveCount(0);
    await expect(hoverImage).toHaveCount(1);
    await cards.nth(0).click();
    await expect(cards.nth(0)).toHaveAttribute("aria-selected", "true");
    const selectedPreview = cards
      .nth(0)
      .locator('img[aria-hidden="true"][src*="/image?"]');
    await expect(selectedPreview).toHaveCount(1);
    await page.mouse.down();
    await expect(hoverImage).toHaveCount(0);
    await page.mouse.up();
    await expect(selectedPreview).toHaveCount(1);
    await cards.nth(1).hover();
    await expect(selectedPreview).toHaveCount(0);
    await cards.nth(0).dblclick();
    const canvas = page.locator('canvas[data-gif-frame="true"]');
    await expect(canvas).toBeVisible();
    await page.getByRole("button", { name: "暂停 GIF" }).click();
    const progress = page.getByRole("slider", { name: "GIF 播放进度" });
    await progress.fill("700");
    await expect
      .poll(() =>
        canvas.evaluate((element: HTMLCanvasElement) =>
          Array.from(
            element.getContext("2d")?.getImageData(0, 0, 1, 1).data ?? []
          )
        )
      )
      .toEqual([0, 0, 255, 255]);
    for (const size of [
      { width: 720, height: 480 },
      { width: 900, height: 600 },
      { width: 1280, height: 800 },
    ]) {
      await app.evaluate(({ BrowserWindow }, bounds) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(
          bounds.width,
          bounds.height
        );
      }, size);
      await expect(progress).toBeInViewport();
      await expect(
        page.getByRole("button", { name: "播放 GIF", exact: true })
      ).toBeInViewport();
    }
    await progress.focus();
    await page.keyboard.press("Escape");
    await expect(canvas).toHaveCount(0);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.setContentSize(900, 600);
      window?.webContents.setZoomFactor(1.25);
    });
    await cards.nth(1).dblclick();
    await expect(canvas).toHaveCount(0);
    const manualPlay = page.getByRole("button", {
      name: "播放 GIF",
      exact: true,
    });
    await expect(manualPlay).toBeInViewport();
    await manualPlay.click();
    await expect(canvas).toBeVisible();
    await expect(progress).toBeInViewport();
  } finally {
    await app.close();
  }
});
