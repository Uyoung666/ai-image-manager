import fs from "node:fs";
import path from "node:path";
import { type ElectronApplication, expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { expectBackgroundWake } from "./helpers/ocean-wake";
import { createTestRuntime, launchTestApp, test } from "./helpers/test-runtime";
import { seedWanderLibrary } from "./helpers/wander";

const SIZES = [
  { width: 720, height: 480, zoom: 1 },
  { width: 900, height: 600, zoom: 1 },
  { width: 1280, height: 800, zoom: 1 },
  { width: 720, height: 480, zoom: 1.5 },
];
const LANGUAGE_LABEL = /^(Language|语言)$/;
const reviewDir = path.resolve(
  ".test-runtime",
  `about-dark-mode-review-${process.pid}-${Date.now()}`
);
let app: ElectronApplication;
let page: Page;

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

test.beforeAll(async () => {
  const root = createTestRuntime("about-page");
  const profile = path.join(root, "profile");
  seedWanderLibrary(profile, { enabled: false, photoCount: 4 });
  const scratch = path.join(root, "scratch");
  fs.mkdirSync(scratch);
  fs.mkdirSync(reviewDir, { recursive: true });
  app = await launchTestApp(root, {
    args: [
      "--no-sandbox",
      "--disable-gpu-sandbox",
      "--enable-unsafe-swiftshader",
      "--use-angle=swiftshader",
      "--e2e",
      path.resolve("."),
    ],
    env: {
      ...process.env,
      AI_IMAGE_MANAGER_E2E_USER_DATA_DIR: profile,
      CI: "e2e",
      APPDATA: path.join(root, "appdata"),
      LOCALAPPDATA: path.join(root, "local"),
      TEMP: scratch,
      TMP: scratch,
    },
    recordVideo: {
      dir: path.join(reviewDir, "video"),
      size: { width: 1280, height: 800 },
    },
  });
  page = await app.firstWindow();
  // Startup can briefly expose a separate loading window before the workspace.
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (
            !candidate.isClosed() &&
            (await candidate
              .locator("main")
              .count()
              .catch((error) => {
                if (candidate.isClosed()) {
                  return 0;
                }
                throw error;
              }))
          ) {
            page = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 30_000 }
    )
    .toBe(true);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.webContents.setZoomFactor(1);
    window.setContentSize(1280, 800);
  });
  await page.addInitScript(() => {
    localStorage.setItem("lang", "en");
    localStorage.setItem("ui.reduceMotion", "false");
  });
  await page.reload();
  await page.locator("main").waitFor();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].focus()
  );
});

test.afterAll(async () => {
  await app?.close();
});

async function navigate(route: string) {
  await page.evaluate((next) => window.__e2eNavigate?.(next), route);
  await page.locator("main").waitFor();
}

async function capture(filename: string) {
  await page.waitForTimeout(750);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, {
    timeout: 20_000,
  });
  const png = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage())
      .toPNG()
      .toString("base64")
  );
  fs.writeFileSync(path.join(reviewDir, filename), Buffer.from(png, "base64"));
}

async function noOverflow() {
  const overflow = await page.evaluate(() =>
    [
      document.documentElement,
      document.body,
      document.querySelector("main"),
    ].map((element) =>
      element ? element.scrollWidth - element.clientWidth : 0
    )
  );
  expect(overflow.every((value) => value <= 2)).toBe(true);
}

async function expectDarkCreatorPalette() {
  const palette = await page.getByTestId("about-creator").evaluate((card) => {
    const context = document.createElement("canvas").getContext("2d");
    if (!context) {
      throw new Error("Missing color sampling context");
    }
    function luminance(color: string) {
      if (!context) {
        throw new Error("Missing color sampling context");
      }
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data)
        .slice(0, 3)
        .map((channel) => {
          const value = channel / 255;
          return value <= 0.040_45
            ? value / 12.92
            : ((value + 0.055) / 1.055) ** 2.4;
        });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    return [
      card,
      ...card.querySelectorAll(".about-creator-panel, .about-creator-contact"),
    ].map((element) => {
      const style = getComputedStyle(element);
      const background = luminance(style.backgroundColor);
      const foreground = luminance(
        element.classList.contains("about-creator-panel")
          ? getComputedStyle(
              card.querySelector(".about-creator-copy") ?? element
            ).color
          : style.color
      );
      return {
        background,
        contrast:
          (Math.max(background, foreground) + 0.05) /
          (Math.min(background, foreground) + 0.05),
      };
    });
  });
  for (const color of palette) {
    expect(color.background).toBeLessThan(0.15);
  }
  expect(palette[1].contrast).toBeGreaterThanOrEqual(4.5);
  expect(palette[2].contrast).toBeGreaterThanOrEqual(4.5);
  await expect(page.locator(".about-creator-cover img")).not.toHaveCSS(
    "filter",
    "none"
  );
}

for (const size of SIZES) {
  test(`about composition fits ${size.width}x${size.height} at ${size.zoom}`, async () => {
    await app.evaluate(({ BrowserWindow }, b) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.setContentSize(b.width, b.height);
      w.webContents.setZoomFactor(b.zoom);
    }, size);
    for (const language of ["zh", "en"]) {
      await navigate("/settings/appearance");
      await page.getByRole("combobox", { name: LANGUAGE_LABEL }).click();
      await page
        .getByRole("option", {
          name: language === "zh" ? "中文 (zh)" : "English (en)",
          exact: true,
        })
        .click();
      for (const theme of ["light", "dark"]) {
        await page.evaluate((theme) => {
          document.documentElement.classList.remove("light", "dark");
          document.documentElement.classList.add(theme);
        }, theme);
        await navigate("/settings/about");
        const creator = page.getByTestId("about-creator");
        await creator.scrollIntoViewIfNeeded();
        await creator.hover();
        await expect(creator).toHaveAttribute("data-expanded", "true");
        await page.waitForTimeout(1100);
        const avatar = creator.locator(".about-creator-cover img");
        await avatar.evaluate((image: HTMLImageElement) => image.decode());
        const framing = await avatar.evaluate((image) => {
          const cover = image.parentElement as HTMLButtonElement;
          const bounds = image.getBoundingClientRect();
          return {
            width: bounds.width / cover.clientWidth,
            height: bounds.height / cover.clientHeight,
          };
        });
        // Keep both eyes and the nose inside the expanded portrait.
        expect(framing.width).toBeCloseTo(framing.height, 1);
        expect(framing.width).toBeLessThanOrEqual(1.5);
        if (theme === "dark") {
          await expectDarkCreatorPalette();
        }
        for (const selector of [
          ".about-creator-cover",
          ".about-creator-copy",
          ".about-creator-links",
          ".about-small-signature",
        ]) {
          const parent = await creator.boundingBox();
          const child = await page.locator(selector).boundingBox();
          if (!(parent && child)) {
            throw new Error("Missing card bounds");
          }
          expect(child.x).toBeGreaterThanOrEqual(parent.x);
          expect(child.x + child.width).toBeLessThanOrEqual(
            parent.x + parent.width + 1
          );
          expect(child.y + child.height).toBeLessThanOrEqual(
            parent.y + parent.height + 1
          );
        }
        await noOverflow();
        await page.locator("main h2").scrollIntoViewIfNeeded();
        await capture(`${size.width}-${size.zoom}-${language}-${theme}.png`);
        await page.getByTestId("about-website").scrollIntoViewIfNeeded();
        await expect
          .poll(() =>
            page
              .locator(".about-browser-preview img")
              .evaluateAll((imgs) =>
                imgs.every((img) => (img as HTMLImageElement).naturalWidth > 0)
              )
          )
          .toBe(true);
        await noOverflow();
      }
    }
  });
}
for (const size of SIZES) {
  test(`inspiration fits ${size.width}x${size.height} at ${size.zoom}`, async () => {
    await app.evaluate(({ BrowserWindow }, b) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.webContents.setZoomFactor(b.zoom);
      w.setContentSize(b.width, b.height);
    }, size);
    await navigate("/settings/appearance");
    await page.getByRole("combobox", { name: LANGUAGE_LABEL }).click();
    await page
      .getByRole("option", {
        name: size.width === 900 ? "English (en)" : "中文 (zh)",
        exact: true,
      })
      .click();
    await page.evaluate(
      (dark) => {
        document.documentElement.classList.toggle("dark", dark);
        document.documentElement.classList.toggle("light", !dark);
      },
      size.width === 900 || size.zoom > 1
    );
    await page.mouse.move(0, 0);
    const external: string[] = [];
    const track = (request: import("@playwright/test").Request) => {
      if (
        request.url().startsWith("https:") &&
        request.resourceType() === "image"
      ) {
        external.push(request.url());
      }
    };
    page.on("request", track);
    // In development, Vite also serves local assets over HTTP.
    const offline = page.url().startsWith("file:");
    if (offline) {
      await page.context().setOffline(true);
    }
    try {
      await navigate("/settings/about");
      await page.locator(".about-crowd-section").waitFor();
      const strip = page.getByTestId("about-gallery");
      await strip.evaluate((node) => node.scrollIntoView({ block: "center" }));
      const guide = page.getByTestId("gallery-guide");
      if (size.width === 720 && size.zoom === 1) {
        await expect(guide).toBeVisible();
        await capture("inspiration-intro.png");
        await guide.click();
      }
      await expect(guide).toHaveCount(0);
      const selected = strip.locator('[aria-current="true"]');
      const first = await selected.getAttribute("data-site");
      await selected.press("ArrowRight");
      await expect(selected).not.toHaveAttribute("data-site", first ?? "");
      await page.waitForTimeout(500);
      await expect(selected).toBeFocused();
      const geometry = await selected.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const parent = el.parentElement?.getBoundingClientRect();
        return {
          ratio: box.width / box.height,
          delta: parent
            ? Math.abs((parent.left + parent.right - box.left - box.right) / 2)
            : Number.POSITIVE_INFINITY,
        };
      });
      expect(geometry.ratio).toBeCloseTo(0.75, 1);
      expect(geometry.delta).toBeLessThan(2);
      await noOverflow();
      const name = `inspiration-${size.width}-${size.zoom}`;
      await selected.evaluate((el) => el.blur());
      await capture(`${name}-flow.png`);
      if (size.width === 1280) {
        const bounds = await selected.boundingBox();
        if (!bounds) {
          throw new Error("Missing center");
        }
        const x = bounds.x + bounds.width / 2;
        const y = bounds.y + bounds.height / 2;
        const previous = await selected.getAttribute("data-site");
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - bounds.width, y, { steps: 10 });
        await page.mouse.up();
        await expect(selected).not.toHaveAttribute("data-site", previous ?? "");
        await page.waitForTimeout(500);
        const dragged = await selected.getAttribute("data-site");
        await page.mouse.wheel(220, 0);
        await expect(selected).not.toHaveAttribute("data-site", dragged ?? "");
        await page.waitForTimeout(600);
      }
      const chosen = await selected.getAttribute("data-site");
      const more = page.getByTestId("inspiration-more");
      await more.scrollIntoViewIfNeeded();
      const settingsScroll = page
        .locator('[data-surface="settings-panel"]')
        .locator("..");
      const top = await settingsScroll.evaluate((el) => el.scrollTop);
      await more.click();
      const list = page.getByTestId("inspiration-sites");
      await expect(list.getByRole("button")).toHaveCount(11);
      await list.evaluate(async (el) => {
        await Promise.all(
          Array.from(el.querySelectorAll("img"), (i) => i.decode())
        );
      });
      await expect(list.locator("img")).toHaveCount(11);
      await noOverflow();
      const spaceGuide = page.getByTestId("space-guide");
      if (size.width === 720 && size.zoom === 1) {
        await expect(spaceGuide).toBeVisible();
        await capture("inspiration-space-intro.png");
        await spaceGuide.click();
      }
      await expect(spaceGuide).toHaveCount(0);
      await capture(`${name}-page.png`);
      await page.locator('[data-collection="worlds"]').click();
      await expect(list.getByRole("button")).toHaveCount(4);
      await page.locator('[data-category="science"]').click();
      await expect(list.getByRole("button")).toHaveCount(2);
      await noOverflow();
      await expect(page.getByTestId("inspiration-back")).toBeInViewport();
      await page.getByTestId("space-help").click();
      await expect(spaceGuide).toBeInViewport();
      await page.keyboard.press("Escape");
      await expect(spaceGuide).toHaveCount(0);
      if (size.zoom === 1) {
        await page.keyboard.press("Escape");
      } else {
        await page.getByTestId("inspiration-back").click();
      }
      await expect(selected).toHaveAttribute("data-site", chosen ?? "");
      await expect(more).toBeFocused();
      await expect
        .poll(() => settingsScroll.evaluate((el) => el.scrollTop))
        .toBeCloseTo(top, 0);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(selected).toHaveCSS("filter", "none");
      expect(external).toEqual([]);
    } finally {
      page.off("request", track);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      if (offline) {
        await page.context().setOffline(false);
      }
    }
  });
}
for (const size of SIZES) {
  test(`dependency marquee fits ${size.width}x${size.height} at ${size.zoom}`, async () => {
    await app.evaluate(({ BrowserWindow }, b) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.webContents.setZoomFactor(b.zoom);
      w.setContentSize(b.width, b.height);
    }, size);
    await page.mouse.move(0, 0);
    await navigate("/settings/about");
    await page.locator(".about-crowd-section").waitFor();
    await page.evaluate(
      (dark) => {
        document.documentElement.classList.toggle("dark", dark);
        document.documentElement.classList.toggle("light", !dark);
      },
      size.width === 900 || size.zoom > 1
    );
    const viewport = page.locator("#about-dependencies");
    const section = viewport.locator("..");
    const tracks = viewport.locator(".about-dependency-track");
    const toggle = section.getByRole("button");
    await section.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(toggle).toBeInViewport();
    await expect(tracks).toHaveCount(2);
    await expect(viewport.getByRole("listitem")).toHaveCount(14);
    await expect(tracks.first()).toHaveCSS("animation-play-state", "running");
    await expect(tracks.first()).toHaveCSS("animation-duration", "36s");
    await expect(tracks.first()).toHaveCSS("animation-direction", "normal");
    await expect(tracks.last()).toHaveCSS("animation-duration", "42s");
    await expect(tracks.last()).toHaveCSS("animation-direction", "reverse");
    await noOverflow();
    await capture(`dependencies-${size.width}-${size.zoom}.png`);
    const height = await section.evaluate((el) => el.clientHeight);
    expect(height).toBeGreaterThanOrEqual(110);
    expect(height).toBeLessThanOrEqual(130);
    for (const track of await tracks.all()) {
      const seam = await track.evaluate((el) => {
        const [original, copy] = Array.from(el.children);
        const a = original.getBoundingClientRect();
        const b = copy.getBoundingClientRect();
        return {
          // Compare layout widths before the fractional animation transform.
          width: original.clientWidth,
          viewportWidth: el.parentElement?.clientWidth ?? 0,
          offset: b.left - a.left - el.getBoundingClientRect().width / 2,
          matches: original.textContent === copy.textContent,
        };
      });
      expect(seam.matches).toBe(true);
      expect(seam.width).toBeGreaterThanOrEqual(seam.viewportWidth);
      expect(Math.abs(seam.offset)).toBeLessThan(1);
    }
    // Target the stationary viewport so the pointer lands on the moving row.
    const { width, height: rowsHeight } = await viewport.evaluate((el) => ({
      width: el.clientWidth,
      height: el.clientHeight,
    }));
    const hoverRow = (fraction: number) =>
      viewport.hover({ position: { x: width / 2, y: rowsHeight * fraction } });
    await hoverRow(0.25);
    await expect(tracks.first()).toHaveCSS("animation-play-state", "paused");
    await expect(tracks.last()).toHaveCSS("animation-play-state", "running");
    await hoverRow(0.75);
    await expect(tracks.first()).toHaveCSS("animation-play-state", "running");
    await expect(tracks.last()).toHaveCSS("animation-play-state", "paused");
    await hoverRow(0.5);
    await expect(tracks.first()).toHaveCSS("animation-play-state", "running");
    await expect(tracks.last()).toHaveCSS("animation-play-state", "running");
    await toggle.press("Space");
    await hoverRow(0.25);
    await page.mouse.move(0, 0);
    await expect(tracks.first()).toHaveCSS("animation-play-state", "paused");
    await expect(tracks.last()).toHaveCSS("animation-play-state", "paused");
    await toggle.press("Enter");
    await expect(tracks.first()).toHaveCSS("animation-play-state", "running");
    await expect(tracks.last()).toHaveCSS("animation-play-state", "running");
    if (size.width === 720) {
      await page.locator("main h2").scrollIntoViewIfNeeded();
      await expect(tracks.first()).toHaveCSS("animation-play-state", "paused");
    }
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(tracks).toHaveCount(0);
      await expect(toggle).toHaveCount(0);
      await expect(viewport.locator("li")).toHaveCount(14);
      await expect(viewport.getByRole("list")).toHaveCSS("flex-wrap", "wrap");
      await noOverflow();
    } finally {
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }
  });
}

test("ocean renders inspiration navigation and the site directory above its backdrop", async () => {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.webContents.setZoomFactor(1);
    w.setContentSize(1280, 800);
  });
  await page.evaluate(() => {
    localStorage.setItem("theme", "dark");
    localStorage.setItem("lang", "zh");
  });
  await page.reload();
  await page.waitForFunction(() => Boolean(window.__e2eNavigate));
  await navigate("/settings/appearance");
  await page.getByRole("combobox", { name: LANGUAGE_LABEL }).click();
  await page.getByRole("option", { name: "中文 (zh)", exact: true }).click();
  await navigate("/settings/plugins");
  const toggle = page
    .locator('[data-plugin-card-id="com.uyoung.theme.ascii-ocean"]')
    .getByRole("checkbox");
  await toggle.locator("..").click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-ascii-ocean",
    "active"
  );
  try {
    await navigate("/settings/about");
    await page.getByTestId("inspiration-more").click();
    const back = page.getByTestId("inspiration-back");
    await expect(back).toBeInViewport();
    await page.mouse.move(0, 0);
    const guide = page.getByTestId("space-guide");
    if (await guide.count()) {
      await guide.click();
    }
    await back.evaluate((el) => el.focus());
    await back.evaluate((el) => el.blur());
    await capture("inspiration-ocean.png");
    await expectBackgroundWake(page, 50, 340, "move");
    await expectBackgroundWake(page, 1210, 400);
    await expect(
      page.getByTestId("inspiration-sites").getByRole("button")
    ).toHaveCount(11);
    // A backdrop with pointer-events:none can hide text even though the button is clickable.
    const label = await sharp(await back.screenshot())
      .greyscale()
      .raw()
      .toBuffer();
    expect(label.some((value) => value > 160)).toBe(true);
    await page.getByTestId("inspiration-scroll").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(back).toBeInViewport();
    await capture("inspiration-ocean-directory.png");
    await back.click();
    await expect(page.getByTestId("about-gallery")).toBeVisible();
  } finally {
    await navigate("/settings/plugins");
    await toggle.locator("..").click();
    await expect(page.locator("html")).not.toHaveAttribute("data-ascii-ocean");
  }
});
test("creator keyboard and reduced motion work offline", async () => {
  await navigate("/settings/about");
  await page.locator(".about-crowd-section").waitFor();
  await page.context().setOffline(true);
  try {
    await navigate("/settings/about");
    const creator = page.getByTestId("about-creator");
    const cover = page.locator(".about-creator-cover");
    await page.mouse.move(0, 0);
    await cover.focus();
    await expect(creator).toHaveAttribute("data-expanded", "true");
    await cover.press("Enter");
    await expect(creator).toHaveAttribute("data-expanded", "false");
    await cover.press("Space");
    await expect(creator).toHaveAttribute("data-expanded", "true");
    await page.waitForTimeout(1000);
    await capture("creator-expanded.png");
    await cover.press("Escape");
    await expect(creator).toHaveAttribute("data-expanded", "false");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(creator).toHaveAttribute("data-expanded", "true");
    await expect(cover).toBeDisabled();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await navigate("/settings/update");
    await navigate("/settings/about");
    await page.getByTestId("about-website").scrollIntoViewIfNeeded();
    await expect(page.getByTestId("about-website")).toBeVisible();
  } finally {
    await page.context().setOffline(false);
  }
});

test("capture desktop interaction", async () => {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setContentSize(1280, 800);
    w.webContents.setZoomFactor(1);
  });
  await navigate("/settings/appearance");
  await page.getByRole("combobox", { name: LANGUAGE_LABEL }).click();
  await page.getByRole("option", { name: "中文 (zh)", exact: true }).click();
  await page.evaluate(() => {
    document.documentElement.classList.remove("dark");
    document.documentElement.classList.add("light");
  });
  await navigate("/settings/about");
  await page.mouse.move(0, 0);
  await page.locator(".about-product-version").focus();
  await page.locator("main h2").scrollIntoViewIfNeeded();
  await capture("desktop-default.png");
  const creator = page.getByTestId("about-creator");
  await expect(creator).not.toHaveCSS("box-shadow", "none");
  await expect(page.locator(".about-creator-panel")).toHaveCSS(
    "background-color",
    "rgb(251, 185, 182)"
  );
  await expect(page.locator(".about-creator-contact")).toHaveCSS(
    "border-radius",
    "20px"
  );
  await expect(page.locator(".about-creator-contact")).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)"
  );
  await expect
    .poll(() =>
      page
        .locator(".about-creator-cover img")
        .evaluate((image) => (image as HTMLImageElement).naturalWidth)
    )
    .toBeGreaterThan(0);
  await creator.evaluate((element) =>
    element.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" })
    )
  );
  await expect(creator).toHaveAttribute("data-expanded", "false");
  await creator.hover();
  await page.locator(".about-creator-cover").focus();
  await expect(creator).toHaveAttribute("data-expanded", "true");
  await page.waitForTimeout(900);
  await capture("desktop-expanded.png");
  await page.evaluate(() => {
    document.documentElement.classList.replace("light", "dark");
  });
  await expectDarkCreatorPalette();
  await capture("desktop-dark-expanded.png");
  await page.mouse.move(0, 0);
  await page.locator(".about-product-version").focus();
  await expect(creator).toHaveAttribute("data-expanded", "false");
  await expectDarkCreatorPalette();
  await capture("desktop-dark-default.png");
  await page.evaluate(() => {
    document.documentElement.classList.replace("dark", "light");
  });
  await expect(page.locator(".about-creator-panel")).toHaveCSS(
    "background-color",
    "rgb(251, 185, 182)"
  );
  await expect(page.locator(".about-creator-cover img")).toHaveCSS(
    "filter",
    "none"
  );
});
