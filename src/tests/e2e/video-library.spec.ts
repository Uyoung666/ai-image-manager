import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type ElectronApplication,
  expect,
  type Locator,
} from "@playwright/test";
import sharp from "sharp";
import { waitForHomeWindow } from "./helpers/home-window";
import { createTestRuntime, launchTestApp, test } from "./helpers/test-runtime";

const IMAGE_PATH = /photo\.png$/;
const FAVORITE_LABEL = /^(取消收藏|收藏)$/;
const VIDEO_COVER_URL = /\/video-cover\?/;
const UPGRADED_COVER = /-cover\.webp/;
const CLIP_FILENAME = /clip\.mp4$/;
const CORRUPT_PATH = /corrupt\.mov$/;
const NEXT_LABEL = /^下一个/;
const THUMBNAILS_LABEL = /^显示\/隐藏缩略图/;
const WINDOW_SIZES = [
  { width: 720, height: 480 },
  { width: 900, height: 600 },
  { width: 1280, height: 800 },
];

async function resizeWindow(
  app: ElectronApplication,
  size: (typeof WINDOW_SIZES)[number]
) {
  await app.evaluate(({ BrowserWindow }, dimensions) => {
    BrowserWindow.getAllWindows()
      .find((window) => window.isVisible())
      ?.setContentSize(dimensions.width, dimensions.height);
  }, size);
}

async function expectInsideWindow(target: Locator) {
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const inside =
          rect.width > 0 &&
          rect.height > 0 &&
          rect.left >= 0 &&
          rect.top >= 0 &&
          rect.right <= innerWidth + 1 &&
          rect.bottom <= innerHeight + 1 &&
          document.documentElement.scrollWidth <= innerWidth + 1;
        return inside
          ? true
          : {
              bounds: rect.toJSON(),
              viewport: [innerWidth, innerHeight],
              pageWidth: document.documentElement.scrollWidth,
            };
      })
    )
    .toBe(true);
}

async function expectLoadedCover(cover: Locator) {
  await expect(cover).toHaveAttribute("src", VIDEO_COVER_URL);
  await expect
    .poll(() => cover.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
}

async function expectPlaying(player: Locator) {
  await expect
    .poll(() =>
      player.evaluate(
        (media: HTMLVideoElement) => !media.paused && media.readyState >= 2
      )
    )
    .toBe(true);
}

async function expectVideoDurationAndFavorite(
  app: ElectronApplication,
  clip: Locator
) {
  const duration = clip.getByText("00:02", { exact: true });
  const removedBadge = clip.getByRole("img", { name: "视频", exact: true });
  const favorite = clip.getByRole("button", { name: FAVORITE_LABEL });
  const page = clip.page();
  await clip.hover();
  await expect(removedBadge).toHaveCount(0);
  await page.mouse.move(1, 1);
  await clip.focus();
  await page.keyboard.press("Tab");
  await expect(favorite).toBeFocused();
  await expect(favorite).toHaveCSS("opacity", "1");
  await page.keyboard.press("Space");
  await expect(favorite).toHaveAttribute("aria-pressed", "true");
  await favorite.blur();

  for (const size of WINDOW_SIZES) {
    await resizeWindow(app, size);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(size.width);
    await expect
      .poll(async () => {
        await duration.scrollIntoViewIfNeeded();
        return duration.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= innerHeight + 1;
        });
      })
      .toBe(true);
    await expectInsideWindow(duration);
    await expect(duration).toHaveCSS("bottom", "8px");
    await expect(duration).toHaveCSS("right", "8px");
    await expect(removedBadge).toHaveCount(0);
  }
}

test("rescans an existing folder and plays video inside the unchanged mixed gallery layout", async () => {
  test.setTimeout(120_000);
  const root = createTestRuntime("video-library");
  const folder = path.join(root, "mixed");
  const profile = path.join(root, "profile");
  fs.mkdirSync(folder);
  fs.copyFileSync(
    path.resolve("src/tests/fixtures/video/sample-h264.mp4"),
    path.join(folder, "clip.mp4")
  );
  fs.writeFileSync(path.join(folder, "corrupt.mov"), "invalid video");
  await sharp({
    create: { width: 144, height: 128, channels: 3, background: "coral" },
  })
    .png()
    .toFile(path.join(folder, "photo.png"));
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = process.env;
  const launch = () =>
    launchTestApp(root, {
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
  let app = await launch();
  try {
    const page = await waitForHomeWindow(app);
    page.setDefaultTimeout(8000);
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [target],
      });
    }, folder);
    await page.evaluate(() => window.__e2eNavigate?.("/settings/library"));
    const importVideos = page.getByRole("checkbox", { name: "导入视频文件" });
    await expect(importVideos).toBeEnabled();
    await importVideos.locator("..").click();
    await expect(importVideos).not.toBeChecked();
    await page.evaluate(() => window.__e2eNavigate?.("/"));
    await page
      .getByRole("button", { name: "添加文件夹", exact: true })
      .first()
      .click();
    const cards = page.locator('main [data-photo-id][role="option"]');
    await expect(cards).toHaveCount(1, { timeout: 25_000 });
    await expect(cards.first()).toHaveAttribute("data-photo-path", IMAGE_PATH);

    await page.evaluate(() => window.__e2eNavigate?.("/settings/library"));
    const rescan = page.getByRole("button", { name: "选择文件夹补扫视频" });
    await expect(importVideos).toBeEnabled();
    await expect(rescan).toBeDisabled();
    await importVideos.locator("..").click();
    await expect(rescan).toBeEnabled();
    for (const size of WINDOW_SIZES) {
      await resizeWindow(app, size);
      await expectInsideWindow(rescan);
    }
    await rescan.click();
    await expect(
      page.getByText("已提交扫描，可在后台导入进度中查看。")
    ).toBeVisible();
    await page.evaluate(() => window.__e2eNavigate?.("/"));
    await expect(cards).toHaveCount(3, { timeout: 25_000 });
    await expect(page.getByRole("group", { name: "素材类型" })).toHaveCount(0);
    await expect(
      page.getByRole("searchbox", { name: "按文件名筛选" })
    ).toHaveCount(0);
    await expect(page.locator("video")).toHaveCount(0);
    const clip = cards.filter({
      has: page.getByAltText("clip.mp4", { exact: true }),
    });
    await expect(clip).toContainText("00:02", { timeout: 25_000 });
    const galleryCover = clip.getByAltText("clip.mp4");
    await expectLoadedCover(galleryCover);
    await expect(galleryCover).toHaveCSS("object-fit", "cover");
    await expectVideoDurationAndFavorite(app, clip);
    await clip.click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除视频" }).click();
    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toContainText("这个视频");
    await expectInsideWindow(confirmation);
    await page.keyboard.press("Escape");
    await expect(confirmation).toHaveCount(0);
    await clip.click();
    await expect(clip).toHaveAttribute("aria-selected", "true");
    const inspector = page.locator(".home-detail-panel-container");
    await expect(inspector).toHaveAccessibleName("视频详情");
    await expectLoadedCover(inspector.locator("[data-video-details] img"));
    for (const size of WINDOW_SIZES) {
      await resizeWindow(app, size);
      await expectInsideWindow(inspector);
      await expectInsideWindow(page.locator("main"));
      await expect(inspector).toHaveRole(
        size.width <= 1120 ? "dialog" : "complementary"
      );
    }
    const selection = page.locator('[data-selection-visible="true"]');
    const exportButton = selection.getByRole("button", {
      name: "导出",
      exact: true,
    });
    await expect(exportButton).toHaveCount(0);
    await page.keyboard.press("Control+Shift+E");
    await expect(
      page.getByRole("dialog", { name: "导出 1 张照片" })
    ).toHaveCount(0);
    const photoCard = cards.filter({
      has: page.getByAltText("photo.png", { exact: true }),
    });
    await photoCard.click({ modifiers: ["Control"] });
    await expect(photoCard).toHaveAttribute("aria-selected", "true");
    await expect(clip).toHaveAttribute("aria-selected", "true");
    await expect(exportButton).toBeVisible();
    await page.keyboard.press("Delete");
    await expect(confirmation).toContainText("1 张照片、1 个视频");
    await page.keyboard.press("Escape");
    await expect(confirmation).toHaveCount(0);
    await page.keyboard.press("Control+Shift+E");
    const exportDialog = page.getByRole("dialog", { name: "导出 1 张照片" });
    await expect(exportDialog).toBeVisible();
    await expect(
      page.getByText("本次处理 1 张照片，跳过 1 个视频", { exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(exportDialog).toHaveCount(0);

    await selection.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("button", { name: "开始选片", exact: true }).click();
    const cullDialog = page.getByRole("dialog", { name: "新建选片" });
    await expect(cullDialog.getByText("1 张照片可参与选片")).toBeVisible();
    await expect(
      cullDialog.getByRole("button", { name: "对决模式" })
    ).toBeDisabled();
    await expect(
      cullDialog.getByRole("button", { name: "开始选片" })
    ).toBeEnabled();
    for (const size of WINDOW_SIZES) {
      await resizeWindow(app, size);
      await expectInsideWindow(cullDialog);
    }
    await page.keyboard.press("Escape");
    await expect(cullDialog).toHaveCount(0);
    await selection.getByRole("button", { name: "取消选择" }).click();
    await expect(clip).toHaveAttribute("aria-selected", "false");
    await page.mouse.move(2, 2);
    await expect(
      page.locator('[data-sonner-toast][data-mounted="true"]')
    ).toHaveCount(0, { timeout: 12_000 });
    const quick = page.locator('[data-overlay-kind="quick-preview"]');
    const openQuick = async () => {
      if ((await clip.getAttribute("aria-selected")) !== "true") {
        await clip.click();
      }
      await expect(clip).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Space");
      await expect(quick).toBeVisible();
    };
    for (const size of WINDOW_SIZES) {
      await resizeWindow(app, size);
      await openQuick();
      const cover = quick.getByAltText("clip.mp4");
      await expectLoadedCover(cover);
      await expect(cover).toHaveCSS("object-fit", "contain");
      await expectInsideWindow(cover);
      await expect(quick.locator("video")).toHaveCount(0);
      await quick.getByRole("button", { name: "播放", exact: true }).click();
      const player = quick.locator("video");
      await expectPlaying(player);
      await expect(player).toHaveCSS("object-fit", "contain");
      await expectInsideWindow(player);
      const handle = await player.elementHandle();
      await page.keyboard.press("Space");
      await expect(quick).toHaveCount(0);
      expect(
        await handle?.evaluate(
          (media: HTMLVideoElement) =>
            media.paused && !media.hasAttribute("src")
        )
      ).toBe(true);
    }
    await openQuick();
    await quick.getByRole("button", { name: "播放", exact: true }).click();
    await expectPlaying(quick.locator("video"));
    const next = quick.getByRole("button", { name: NEXT_LABEL });
    await page.keyboard.press(
      (await next.isEnabled()) ? "ArrowRight" : "ArrowLeft"
    );
    await expect(quick.locator("video")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(quick).toHaveCount(0);

    await openQuick();
    await quick.getByRole("button", { name: "播放", exact: true }).click();
    const previousPlayer = await quick.locator("video").elementHandle();
    await page.keyboard.press("Enter");
    await expect(quick).toHaveCount(0);
    expect(
      await previousPlayer?.evaluate(
        (media: HTMLVideoElement) => media.paused && !media.hasAttribute("src")
      )
    ).toBe(true);
    const player = page.locator("video");
    await expect(player).toHaveCSS("object-fit", "contain");
    await expect
      .poll(() =>
        player.evaluate((element: HTMLVideoElement) => element.readyState)
      )
      .toBeGreaterThanOrEqual(2);
    const strip = page.locator("[data-lightbox-thumbnail-strip]");
    if (!(await strip.isVisible())) {
      await page.getByRole("button", { name: THUMBNAILS_LABEL }).click();
    }
    await expectLoadedCover(
      strip.getByRole("button", { name: CLIP_FILENAME }).locator("img")
    );
    await player.evaluate((element: HTMLVideoElement) => {
      element.pause();
      element.currentTime = 1.25;
    });
    await expect
      .poll(() =>
        player.evaluate((element: HTMLVideoElement) => element.seeking)
      )
      .toBe(false);
    for (const size of WINDOW_SIZES) {
      await resizeWindow(app, size);
      await expectInsideWindow(player);
      await expectInsideWindow(strip);
      await page.keyboard.press("i");
      const details = page
        .locator('aside[aria-label="视频详情"]')
        .filter({
          has: page.locator("[data-video-details]"),
        })
        .last();
      await expectInsideWindow(details);
      await expect(details).toContainText("00:02");
      await expect(details.locator("details")).not.toHaveAttribute("open");
      await details.locator("summary").click();
      await expect(details.getByText("视频编码")).toBeVisible();
      expect(
        await details.evaluate((node) => node.clientWidth)
      ).toBeLessThanOrEqual(340);
      await page.keyboard.press("Escape");
      await expect(player).toBeVisible();
      expect(
        await player.evaluate((node: HTMLVideoElement) => node.currentTime)
      ).toBeCloseTo(1.25);
      await page.getByRole("button", { name: THUMBNAILS_LABEL }).click();
      await expect(strip).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(strip).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(player).toHaveCount(0);

    const corrupt = cards
      .and(page.locator("[data-media-type=video]"))
      .filter({ hasNot: page.getByAltText("clip.mp4", { exact: true }) });
    await expect(corrupt).toHaveAttribute("data-photo-path", CORRUPT_PATH);
    await expect(corrupt.getByText("视频", { exact: true })).toBeVisible();
    await corrupt.click();
    await expect(corrupt).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Space");
    await expect(quick.locator("img")).toHaveCount(0);
    await quick.getByRole("button", { name: "播放", exact: true }).click();
    await expect(
      quick.getByRole("button", { name: "使用系统播放器打开" })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(quick).toHaveCount(0);
    const folderNode = page.getByRole("treeitem", {
      name: folder,
      exact: true,
    });
    const rescanFolder = page.getByRole("button", { name: "重新扫描此文件夹" });
    const folderMenu = page
      .locator('[data-overlay-kind="context-menu"]')
      .filter({ has: rescanFolder });
    for (const size of WINDOW_SIZES) {
      await resizeWindow(app, size);
      if (size.width <= 840) {
        await page.getByRole("button", { name: "展开侧边栏" }).click();
      }
      await folderNode.click({ button: "right" });
      await expectInsideWindow(folderMenu);
      await page.keyboard.press("Escape");
      await expect(rescanFolder).toHaveCount(0);
    }
    await folderNode.click({ button: "right" });
    await rescanFolder.click();
    await expect(cards).toHaveCount(3);

    // Match the affected catalogue: a current-size cover still exists, but the
    // photo thumbnail audit erased its database reference.
    await app.close();
    const movedData = path.join(root, "migrated");
    fs.mkdirSync(movedData);
    fs.cpSync(path.join(profile, "data"), path.join(movedData, "data"), {
      recursive: true,
    });
    const coverDir = path.join(movedData, "video-covers");
    fs.cpSync(path.join(profile, "video-covers"), coverDir, {
      recursive: true,
      preserveTimestamps: true,
    });
    const sqlite = new DatabaseSync(
      path.join(movedData, "data", "ai-image-manager.db")
    );
    let coverFile: string;
    try {
      const row = sqlite
        .prepare("SELECT id, thumbnail_path FROM photos WHERE filename = ?")
        .get("clip.mp4");
      expect(row?.thumbnail_path).toBeTruthy();
      coverFile = path.join(coverDir, `${row?.id}-cover.webp`);
      sqlite
        .prepare(
          "UPDATE photos SET thumbnail_path = NULL, video_cover_version = 1 WHERE id = ?"
        )
        .run(Number(row?.id));
    } finally {
      sqlite.close();
    }
    const preservedCoverTime = fs.statSync(coverFile).mtimeMs;
    const configPath = path.join(profile, "app-config.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    fs.writeFileSync(
      configPath,
      JSON.stringify({ ...config, dataPath: movedData })
    );
    app = await launch();
    const reopened = await waitForHomeWindow(app);
    const restoredCover = reopened.locator("main").getByAltText("clip.mp4");
    await expectLoadedCover(restoredCover);
    await expect(restoredCover).toHaveAttribute("src", UPGRADED_COVER);
    expect(fs.statSync(coverFile).mtimeMs).toBe(preservedCoverTime);
    await app.close();
    app = await launch();
    const restarted = await waitForHomeWindow(app);
    const retainedCover = restarted.locator("main").getByAltText("clip.mp4");
    await expectLoadedCover(retainedCover);
    expect(fs.statSync(coverFile).mtimeMs).toBe(preservedCoverTime);

    fs.writeFileSync(coverFile, "corrupt cache");
    const responseStatus = await retainedCover.evaluate(
      async (image: HTMLImageElement) =>
        (await fetch(image.src, { cache: "no-store" })).status
    );
    expect(responseStatus).toBe(404);
    await expect.poll(() => fs.statSync(coverFile).size).toBeGreaterThan(32);
    await expectLoadedCover(retainedCover);
  } finally {
    await app.close();
  }
});
