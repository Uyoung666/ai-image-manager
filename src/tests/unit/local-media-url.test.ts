import { vi } from "vitest";
import { getHttpPortSync } from "@/utils/http-port";
import {
  previewRepairVersion,
  toDuelPreviewUrl,
  toGalleryThumbnailUrl,
  toHttpMediaUrl,
  toLocalMediaUrl,
  toOriginalMediaUrl,
  toPreviewUrl,
} from "@/utils/local-media-url";

vi.mock("@/utils/http-port", () => ({
  getHttpPort: vi.fn(async () => 45_678),
  getHttpPortSync: vi.fn(() => 45_678),
}));

describe("local media URL cache version", () => {
  it("changes gallery request versions after preview repair without changing source identity", () => {
    const source = "accepted-source";
    const repaired = "C:\\cache\\g-identity-v5-md-1-r-0123456789abcdef.webp";
    const before = toGalleryThumbnailUrl(7, 256, "7", source);
    const after = toGalleryThumbnailUrl(
      7,
      256,
      `7${previewRepairVersion(repaired)}`,
      source
    );
    expect(after).not.toBe(before);
    expect(new URL(after).searchParams.get("rv")).toBe(source);
    expect(previewRepairVersion("C:\\cache\\ordinary.webp")).toBe("");
  });
  it("encodes optional source revisions without changing the original file path", () => {
    const file = "C:\\photos\\same name.jpg";
    const revision = "C:\\cache\\new & preview.webp";
    const original = new URL(toLocalMediaUrl(file));
    expect(original.searchParams.has("rv")).toBe(false);
    const updated = new URL(toLocalMediaUrl(file, revision));
    expect(updated.searchParams.get("path")).toBe(file);
    expect(updated.searchParams.get("rv")).toBe(revision);
    expect(updated.href).not.toBe(original.href);
    const raw = new URL(toPreviewUrl("C:\\photos\\same name.cr3", revision));
    expect(raw.searchParams.get("rv")).toBe(revision);
    expect(toLocalMediaUrl(null, revision)).toBe("");
    expect(toPreviewUrl(undefined, revision)).toBe("");
  });

  it("versions the local protocol fallback without adding revisions to existing callers", () => {
    vi.mocked(getHttpPortSync).mockReturnValue(null);
    try {
      const file = "C:\\photos\\same name.jpg";
      const original = toLocalMediaUrl(file);
      expect(original).toBe("local-media://C%3A/photos/same%20name.jpg");
      expect(toLocalMediaUrl(file, "new & current")).toBe(
        `${original}?rv=new%20%26%20current`
      );
      expect(toPreviewUrl(file, "new & current")).toBe(
        `${original}?rv=new%20%26%20current`
      );
    } finally {
      vi.mocked(getHttpPortSync).mockReturnValue(45_678);
    }
  });

  it("versions gallery policy separately from source identity and legacy paths", () => {
    const url = new URL(toGalleryThumbnailUrl(1, 256, "geometry", "identity"));
    expect(url.searchParams.get("gv")).toBe("2");
    expect(url.searchParams.get("rv")).toBe("identity");
    expect(url.searchParams.has("path")).toBe(false);
    expect(
      new URL(
        toGalleryThumbnailUrl(1, 256, "geometry", undefined, true)
      ).searchParams.get("select")
    ).toBe("1");
    const repair = new URL(
      toGalleryThumbnailUrl(1, 512, "geometry", "identity", false, true)
    );
    expect(repair.searchParams.get("repair")).toBe("1");
    expect(repair.searchParams.has("select")).toBe(false);
    expect(url.searchParams.has("repair")).toBe(false);
  });
  it("versions thumbnail and original image URLs", () => {
    expect(toLocalMediaUrl("C:\\photos\\one.webp")).toContain(
      "/thumbnail?path="
    );
    expect(toLocalMediaUrl("C:\\photos\\one.jpg")).toContain("/image?path=");
    expect(toLocalMediaUrl("C:\\photos\\one.jpg")).toContain("&v=2");
  });

  it("uses the read-only image route for a WebP original", () => {
    const file = "D:/photos/source.webp";
    const url = new URL(toOriginalMediaUrl(file, "source-revision"));
    expect(url.pathname).toBe("/image");
    expect(url.searchParams.get("path")).toBe(file);
    expect(url.searchParams.get("rv")).toBe("source-revision");
  });

  it("versions RAW and duel preview URLs", () => {
    expect(toPreviewUrl("C:\\photos\\one.cr3")).toContain("/preview?path=");
    expect(toPreviewUrl("C:\\photos\\one.cr3")).toContain("&v=2");
    expect(toDuelPreviewUrl("C:\\cache\\one.jpg")).toContain("&v=2");
  });

  it("versions asynchronously constructed media URLs", async () => {
    await expect(toHttpMediaUrl("C:\\photos\\one.jpg")).resolves.toContain(
      "&v=2"
    );
  });

  it("adds the HTTP media authentication token when preload provides one", () => {
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { httpAuthToken: "test-token" },
    });

    expect(toLocalMediaUrl("C:\\photos\\one.jpg")).toContain(
      "&token=test-token"
    );
    Reflect.deleteProperty(window, "electronAPI");
  });
});
