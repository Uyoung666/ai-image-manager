import { expect, type Page } from "@playwright/test";

export async function expectBackgroundWake(
  page: Page,
  x: number,
  y: number,
  action: "move" | "click" = "click"
) {
  await page.mouse.move(0, 0);
  const canvas = page.locator(".ascii-ocean-canvas");
  await canvas.evaluate(
    (element, point) => {
      const surface = element as HTMLCanvasElement;
      const context = surface.getContext("2d");
      if (!context) {
        throw new Error("Expected the ocean canvas context");
      }
      const rect = surface.getBoundingClientRect();
      const scale = surface.width / rect.width;
      const centerX = (point.x - rect.left) * scale;
      const centerY = (point.y - rect.top) * scale;
      let dots = 0;
      const { drawImage, fillRect } = context;
      context.drawImage = new Proxy(drawImage, {
        apply(original, receiver, args) {
          dots = 0;
          Reflect.apply(original, receiver, args);
        },
      });
      context.fillRect = (left, top, width, height) => {
        fillRect.call(context, left, top, width, height);
        const { a: ratio } = context.getTransform();
        if (
          Math.hypot(left * ratio - centerX, top * ratio - centerY) <
          30 * scale
        ) {
          dots += 1;
          if (dots >= 5) {
            surface.dataset.testWake = "true";
          }
        }
      };
      surface.addEventListener(
        "stop-wake-probe",
        () => {
          context.drawImage = drawImage;
          context.fillRect = fillRect;
          delete surface.dataset.testWake;
        },
        { once: true }
      );
    },
    { x, y }
  );
  try {
    await page.mouse[action](x, y);
    await expect(canvas).toHaveAttribute("data-test-wake", "true");
  } finally {
    await canvas.dispatchEvent("stop-wake-probe");
  }
}
