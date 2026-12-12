import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import sharp from "sharp";
import { waitForHomeWindow } from "./helpers/home-window";
import { createTestRuntime, launchTestApp, test } from "./helpers/test-runtime";

const GIF_BADGE = /^GIF/;
const LOADING_PREVIEW = /opacity-0/;
const DISCOVERY_TAGS = ["GIF测试雨天", "GIF测试海浪"];
const WINDOW_SIZES = [
  { width: 720, height: 480 },
  { width: 900, height: 600 },
  { width: 1280, height: 800 },
];

async function expectStableProgressBounds(progress: Locator) {
  const measure = () =>
    progress.evaluate((element) => {
      const { left, width } = element.getBoundingClientRect();
      return {
        left,
        width,
        labelWidth: element.nextElementSibling?.getBoundingClientRect().width,
        toolbarWidth: element.parentElement?.getBoundingClientRect().width,
      };
    });
  const seek = async (time: string) => {
    await progress.fill(time);
    await expect(progress).toHaveAttribute(
      "aria-valuetext",
      (Number(time) / 1000).toFixed(1)
    );
  };
  await seek("900");
  const bounds = await measure();
  for (const time of ["1000", "1100", "9900", "10000", "10100"]) {
    await seek(time);
    expect(await measure(), `progress bounds at ${time} ms`).toEqual(bounds);
  }
}

async function expectSearchGifPreview(app: ElectronApplication, page: Page) {
  const input = page.locator(".home-search-input");
  const panel = page.locator('[data-overlay-kind="search-suggestions"]');
  const discovery = panel.getByRole("region", { name: "探索你的图库" });
  const first = discovery.getByRole("option", { name: DISCOVERY_TAGS[0] });
  const second = discovery.getByRole("option", { name: DISCOVERY_TAGS[1] });
  const preview = discovery.locator('img[src*="/image?"]');
  await input.click();

  for (const size of [
    ...WINDOW_SIZES,
    { width: 900, height: 600, zoom: 1.25 },
  ]) {
    await app.evaluate(({ BrowserWindow }, bounds) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.setContentSize(bounds.width, bounds.height);
      window?.webContents.setZoomFactor("zoom" in bounds ? bounds.zoom : 1);
    }, size);
    await expect(first.getByText("GIF", { exact: true })).toBeInViewport();
    await expect(preview).toHaveCount(0);
    await input.hover();
    await first.hover();
    await expect(preview).toHaveCount(1);
    await expect(preview).not.toHaveClass(LOADING_PREVIEW);
    await expect(
      first.getByText(DISCOVERY_TAGS[0], { exact: true })
    ).toBeInViewport();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const panelElement = document.querySelector(
            '[data-overlay-kind="search-suggestions"]'
          );
          const rect = panelElement?.getBoundingClientRect();
          const main = document.querySelector("main");
          return Boolean(
            rect &&
              rect.left >= -1 &&
              rect.top >= -1 &&
              rect.right <= innerWidth + 1 &&
              rect.bottom <= innerHeight + 1 &&
              document.documentElement.scrollWidth <= innerWidth + 1 &&
              main &&
              main.scrollWidth <= main.clientWidth + 1
          );
        })
      )
      .toBe(true);

    if (size.width === 1280) {
      const colors = new Set<number>();
      await expect
        .poll(
          async () => {
            const screenshot = await preview.screenshot({
              animations: "allow",
            });
            const { data, info } = await sharp(screenshot)
              .removeAlpha()
              .raw()
              .toBuffer({ resolveWithObject: true });
            const offset =
              (Math.floor(info.height / 3) * info.width +
                Math.floor(info.width / 2)) *
              info.channels;
            if (data[offset] > 200 && data[offset + 2] < 30) {
              colors.add(0);
            }
            if (data[offset + 2] > 200 && data[offset] < 30) {
              colors.add(2);
            }
            return colors.size;
          },
          { intervals: [100] }
        )
        .toBe(2);
      await second.hover();
      await expect(second.locator('img[src*="/image?"]')).toHaveCount(1);
      await expect(preview).toHaveCount(1);
    }
    await input.hover();
    await expect(preview).toHaveCount(0);
  }

  await first.hover();
  await expect(preview).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect(preview).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await second.hover();
  // Observe for longer than the intentional hover delay.
  await page.waitForTimeout(400);
  await expect(preview).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await first.click();
  await expect(panel).toHaveCount(0);
  await expect(input).toHaveValue(`"${DISCOVERY_TAGS[0]}"`);
  await expect(page.locator('main [data-photo-id][role="option"]')).toHaveCount(
    1
  );
  await page.getByRole("button", { name: "清除搜索", exact: true }).click();
  await expect(page.locator('main [data-photo-id][role="option"]')).toHaveCount(
    2
  );
  await input.blur();
}

test("GIF search, gallery and lightbox previews fit the window size matrix", async () => {
  test.setTimeout(120_000);
  const root = createTestRuntime("gif-playback");
  const folder = path.join(root, "images");
  const parent = path.join(root, "library");
  const movedFolder = path.join(parent, "images");
  const profile = path.join(root, "profile");
  fs.mkdirSync(folder);
  fs.mkdirSync(parent);
  const side = 32;
  const delays = Array.from({ length: 22 }, (_, i) => (i % 2 ? 700 : 300));
  const data = Buffer.alloc(side ** 2 * 3 * delays.length);
  for (let frame = 0; frame < delays.length; frame++) {
    const channel = frame % 2 ? 2 : 0;
    for (let pixel = 0; pixel < side ** 2; pixel++) {
      data[(frame * side ** 2 + pixel) * 3 + channel] = 255;
    }
  }
  const gif = await sharp(data, {
    raw: {
      width: side,
      height: side * delays.length,
      channels: 3,
      pageHeight: side,
    },
  })
    .gif({ delay: delays, loop: 0 })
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
      { timeout: 5000 }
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
      for (const [index, name] of DISCOVERY_TAGS.entries()) {
        const tag = db
          .prepare("INSERT INTO tags (name, created_at) VALUES (?, ?)")
          .run(name, Date.now());
        db.prepare(
          "INSERT INTO photo_tags (photo_id, tag_id) VALUES (?, ?)"
        ).run(ids[index], tag.lastInsertRowid);
      }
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
    // In compact mode the inspector intentionally blocks the gallery.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(900, 600);
    });
    await page.waitForFunction(() => innerWidth === 900);
    await cards.nth(0).click();
    await expect(cards.nth(0)).toHaveAttribute("aria-selected", "true");
    const backdrop = page.locator(".photo-detail-panel-backdrop");
    await expect(backdrop).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 800);
    });
    await expect(backdrop).toBeHidden();
    await expect(cards.nth(0)).toHaveAttribute("aria-selected", "true");
    const selectedPreview = cards
      .nth(0)
      .locator('img[aria-hidden="true"][src*="/image?"]');
    // Opening the details panel can reflow and scroll the masonry grid.
    // Re-enter the selected card at its new position before testing pointer-up.
    await page.mouse.move(0, 0);
    await cards.nth(0).hover();
    await expect(selectedPreview).toHaveCount(1);
    await page.mouse.down();
    await expect(hoverImage).toHaveCount(0);
    await page.mouse.up();
    await expect(selectedPreview).toHaveCount(1);
    await cards.nth(1).hover();
    await expect(selectedPreview).toHaveCount(0);
    await cards.nth(0).click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "复制静态画面" })
    ).toBeVisible();
    await page.getByRole("menuitem", { name: "删除 GIF" }).click();
    await expect(page.getByRole("alertdialog")).toContainText("这个 GIF");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(cards.nth(0)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Control+Shift+E");
    const output = page.getByRole("dialog", { name: "导出 1 个 GIF" });
    const notice = output.getByText("其中 1 张动态 GIF 将生成静态画面", {
      exact: false,
    });
    await expect(output).toBeVisible();
    await expect(notice).toHaveCount(0);
    await output.getByRole("button", { name: "JPEG 副本" }).click();
    await expect(notice).toBeVisible();
    await output.getByRole("button", { name: "原图", exact: true }).click();
    await expect(notice).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-overlay-kind="dialog"]')).toHaveCount(0);
    await page.keyboard.press("Control+Shift+C");
    const convert = page.getByRole("dialog", {
      name: "格式转换 (1 项)",
      exact: true,
    });
    await expect(convert).toBeVisible();
    await expect(
      convert.getByText("其中 1 张动态 GIF 将生成静态画面", { exact: false })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(convert).toHaveCount(0);
    await expect(cards.first()).toHaveAttribute("aria-selected", "true");
    await cards.first().focus();
    await page.keyboard.press("Space");
    const quickGif = page.locator('canvas[data-quick-gif="true"]');
    await expect(quickGif).toBeVisible();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(quickGif).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.emulateMedia({ reducedMotion: "no-preference" });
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
    const toggleStrip = page.getByRole("button", {
      name: "显示/隐藏缩略图 (T)",
    });
    await toggleStrip.click();
    const strip = page.locator("[data-lightbox-thumbnail-strip]");
    const badges = strip.getByText("GIF", { exact: true });
    await expect(badges).toHaveCount(2);
    for (const size of WINDOW_SIZES) {
      await app.evaluate(({ BrowserWindow }, bounds) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(
          bounds.width,
          bounds.height
        );
      }, size);
      await expect(badges.first()).toBeInViewport({ ratio: 1 });
      await expect(badges.last()).toBeInViewport({ ratio: 1 });
      await expect(progress).toBeInViewport();
      await expect(
        page.getByRole("button", { name: "播放 GIF", exact: true })
      ).toBeInViewport();
      await expectStableProgressBounds(progress);
    }
    await progress.focus();
    await page.keyboard.press("Escape");
    await expect(strip).toHaveCount(0);
    await expect(canvas).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(canvas).toHaveCount(0);

    await expectSearchGifPreview(app, page);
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
    await toggleStrip.click();
    await expect(badges.last()).toBeInViewport({ ratio: 1 });
    await expect(manualPlay).toBeInViewport();
    await manualPlay.click();
    await expect(canvas).toBeVisible();
    await expect(progress).toBeInViewport();
    await page.getByRole("button", { name: "暂停 GIF" }).click();
    await expectStableProgressBounds(progress);
  } finally {
    await app.close();
  }
});
