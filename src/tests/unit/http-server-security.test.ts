import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase } from "@/db";
import { photos } from "@/db/schema";
import {
  getHttpServerAuthToken,
  startHttpServerEarly,
  stopHttpServer,
} from "@/services/http-server";
import {
  generateThumbnail,
  getDuelPreviewPath,
  getThumbnailPath,
  initThumbnailer,
  isManagedThumbnailPath,
  stopThumbnailer,
} from "@/services/thumbnailer";
import { TestRuntime } from "@/tests/helpers/test-runtime";

const state = vi.hoisted(() => ({ root: "" }));
vi.mock("@/utils/data-path", () => ({ getDataPath: () => state.root }));
vi.mock("@/utils/folder-paths", () => ({ getFolderPaths: () => [] }));

function request(
  port: number,
  requestPath: string,
  headers?: Record<string, string>,
  method = "GET"
): Promise<{
  body: Buffer;
  headers: http.IncomingHttpHeaders;
  status: number;
}> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", method, path: requestPath, port, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            body: Buffer.concat(chunks),
            headers: res.headers,
            status: res.statusCode ?? 0,
          })
        );
      }
    );
    req.on("error", reject);
    req.end();
  });
}

describe("HTTP media server security", () => {
  let port: number;
  let runtime: TestRuntime;
  let image: string;
  let imageBytes: Buffer;

  beforeAll(async () => {
    runtime = new TestRuntime("http-security");
    state.root = runtime.root;
    initThumbnailer();
    image = path.join(runtime.root, "authorized.png");
    imageBytes = await sharp({
      create: { width: 4, height: 6, channels: 3, background: "#2179ac" },
    })
      .png()
      .toBuffer();
    await fs.promises.writeFile(image, imageBytes);
    port = await startHttpServerEarly();
  });

  afterAll(async () => {
    await stopHttpServer();
    await stopThumbnailer();
    closeDatabase();
    runtime?.cleanup();
  });

  it("requires the per-process media token", async () => {
    const response = await request(port, "/image?path=%2Foutside.jpg", {
      origin: "https://evil.example",
    });
    expect(response.status).toBe(401);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("validates project media IDs before resolving any filesystem path", async () => {
    const token = getHttpServerAuthToken();
    expect(
      (
        await request(
          port,
          `/shooting-project-preview?projectId=../../&photoId=1&token=${token}`
        )
      ).status
    ).toBe(400);
    expect(
      (await request(port, "/shooting-project-preview?projectId=1&photoId=1"))
        .status
    ).toBe(401);
    const uuid = "b4b7db0d-825a-460d-a4c0-c38c10f9028d";
    expect(
      (
        await request(
          port,
          `/shooting-project-preview?projectId=${uuid}&photoId=${uuid}&path=${encodeURIComponent(image)}&token=${token}`
        )
      ).status
    ).toBe(400);
  });

  it("grants an explicit active library photo access without exposing its siblings", async () => {
    const external = new TestRuntime("http-explicit-file");
    const directory = path.join(external.root, "outside-library");
    await fs.promises.mkdir(directory);
    const allowed = path.join(directory, "selected.webp");
    const sibling = path.join(directory, "unselected.webp");
    const webp = await sharp(imageBytes).webp().toBuffer();
    await fs.promises.writeFile(allowed, webp);
    await fs.promises.writeFile(sibling, webp);
    getDatabase()
      .insert(photos)
      .values({ path: allowed, filename: "selected.webp" })
      .run();
    const token = getHttpServerAuthToken();
    try {
      const explicit = getDatabase()
        .select()
        .from(photos)
        .all()
        .find((photo) => photo.path === allowed);
      expect(explicit).toBeDefined();
      const thumbnail = await request(
        port,
        `/photo-thumbnail?id=${explicit?.id}&edge=512&token=${token}`
      );
      expect(thumbnail.status).toBe(200);
      expect(thumbnail.headers["content-type"]).toBe("image/webp");
      expect(
        (
          await request(
            port,
            `/image?path=${encodeURIComponent(allowed)}&token=${token}`
          )
        ).status
      ).toBe(200);
      expect(
        (
          await request(
            port,
            `/image?path=${encodeURIComponent(sibling)}&token=${token}`
          )
        ).status
      ).toBe(403);
    } finally {
      external.cleanup();
    }
  });

  it("reads a synthetic WebP original and leaves its bytes intact after a bad read", async () => {
    const source = path.join(runtime.root, "synthetic-original.webp");
    const bytes = await sharp(imageBytes).webp().toBuffer();
    const token = getHttpServerAuthToken();
    const url = `/image?path=${encodeURIComponent(source)}&token=${token}`;
    await fs.promises.writeFile(source, bytes);
    expect(isManagedThumbnailPath(source)).toBe(false);
    const response = await request(port, url);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(bytes);
    const unreadableBytes = Buffer.from("unreadable synthetic image");
    await fs.promises.writeFile(source, unreadableBytes);
    const unreadable = await request(port, url);
    if (unreadable.status === 200) {
      await expect(sharp(unreadable.body).metadata()).rejects.toThrow();
    }
    for (const route of ["thumbnail", "duel-preview"]) {
      const response = await request(
        port,
        `/${route}?path=${encodeURIComponent(source)}&token=${token}`
      );
      expect(response.status).toBe(404);
      expect(await fs.promises.readFile(source)).toEqual(unreadableBytes);
    }
  });

  it("repairs the application's known thumbnail and PK preview", async () => {
    getDatabase()
      .insert(photos)
      .values({
        path: image,
        filename: path.basename(image),
      })
      .run();
    const token = getHttpServerAuthToken();
    for (const [route, cache] of [
      ["thumbnail", getThumbnailPath(image, "md")],
      ["duel-preview", getDuelPreviewPath(image)],
    ]) {
      await fs.promises.writeFile(cache, "corrupt cache fixture");
      expect(isManagedThumbnailPath(cache)).toBe(true);
      const response = await request(
        port,
        `/${route}?path=${encodeURIComponent(cache)}&token=${token}`
      );
      expect(response.status).toBe(200);
      expect((await sharp(response.body).metadata()).width).toBe(4);
      expect(await fs.promises.readFile(image)).toEqual(imageBytes);
    }
  });

  it("repairs the current thumbnail even if the original cached result is still in memory", async () => {
    const thumb = await generateThumbnail(image, "md");
    getDatabase()
      .update(photos)
      .set({ thumbnailPath: thumb.thumbnailPath })
      .where(eq(photos.path, image))
      .run();
    await fs.promises.writeFile(
      thumb.thumbnailPath,
      "corrupt warm cache fixture"
    );
    const token = getHttpServerAuthToken();
    const response = await request(
      port,
      `/thumbnail?path=${encodeURIComponent(thumb.thumbnailPath)}&token=${token}`
    );
    expect(response.status).toBe(200);
    expect((await sharp(response.body).metadata()).width).toBe(4);
    expect(await fs.promises.readFile(image)).toEqual(imageBytes);
  });

  it("rejects a multibyte token without interrupting subsequent authorized image requests", async () => {
    const token = getHttpServerAuthToken();
    const invalidToken = "中".repeat(token.length);
    const imagePath = encodeURIComponent(image);
    const rejected = await request(
      port,
      `/image?path=${imagePath}&token=${encodeURIComponent(invalidToken)}`
    );
    expect(rejected.status).toBe(401);
    const authorized = await request(
      port,
      `/image?path=${imagePath}&token=${encodeURIComponent(token)}`
    );
    expect(authorized.status).toBe(200);
    expect(authorized.headers["content-type"]).toBe("image/png");
    expect(authorized.body.equals(imageBytes)).toBe(true);
  });

  it("protects ID thumbnails and rejects unrestricted sizes before reading the database", async () => {
    expect((await request(port, "/photo-thumbnail?id=1&edge=512")).status).toBe(
      401
    );
    const token = encodeURIComponent(getHttpServerAuthToken());
    expect(
      (await request(port, `/photo-thumbnail?id=1&edge=513&token=${token}`))
        .status
    ).toBe(400);
    expect(
      (await request(port, `/photo-thumbnail?id=-1&edge=512&token=${token}`))
        .status
    ).toBe(400);
  });

  it("does not grant wildcard CORS even with a valid token", async () => {
    const token = encodeURIComponent(getHttpServerAuthToken());
    const response = await request(
      port,
      `/image?token=${token}`,
      { origin: "https://evil.example" },
      "OPTIONS"
    );
    expect(response.status).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
