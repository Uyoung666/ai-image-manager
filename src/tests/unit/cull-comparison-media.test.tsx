import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CullComparisonPane } from "@/components/CullComparisonPane";
import { FIT_COMPARISON_VIEW } from "@/utils/cull-comparison-view";

vi.mock("@/hooks/use-browse-image", () => ({
  useBrowseArea: () => ({ area: { width: 500, height: 400 }, dpr: 1.25 }),
}));
vi.mock("@/utils/http-port", () => ({ getHttpPortSync: () => 45_678 }));
vi.mock("@/actions/cull", () => ({
  cullActions: {
    ensureDuelPreview: async () => ({ strategy: "use_original" }),
    getPhotoMedia: async () => ({
      previewUrl: "http://localhost/preview.jpg",
      originalUrl: "http://localhost/original.jpg",
    }),
  },
}));

const visible = vi.fn();
const photo = {
  id: 1,
  path: "original.jpg",
  filename: "original.jpg",
  fileDate: null,
  thumbnailPath: null,
  duelPreviewPath: "preview.jpg",
  width: 200,
  height: 150,
};
const client = new QueryClient();
function pane(inspect = false, project = false, id = 1) {
  return (
    <QueryClientProvider client={client}>
      <CullComparisonPane
        active
        itemId={id}
        key={id}
        onActivate={vi.fn()}
        onChange={vi.fn()}
        onMediaState={visible}
        onScaleChange={vi.fn()}
        photo={
          project
            ? {
                ...photo,
                source: {
                  kind: "project",
                  projectId: "project",
                  photoId: String(id),
                },
              }
            : photo
        }
        sessionId={1}
        view={
          inspect
            ? { ...FIT_COMPARISON_VIEW, mode: "pixels" }
            : FIT_COMPARISON_VIEW
        }
      />
    </QueryClientProvider>
  );
}
function imageFor(part: string) {
  const images = screen
    .getByTestId("cull-comparison-pane")
    .querySelectorAll("img");
  const image = Array.from(images).find((img) => img.src.includes(part));
  if (!image) {
    throw new Error(`Missing picture: ${part}`);
  }
  return image;
}
async function decode(image: HTMLImageElement, pending = Promise.resolve()) {
  Object.defineProperties(image, {
    naturalWidth: { value: 200, configurable: true },
    naturalHeight: { value: 150, configurable: true },
    decode: { value: () => pending, configurable: true },
  });
  await act(() => Promise.resolve(fireEvent.load(image)));
}

it("keeps the preview visible until each newly mounted original decodes", async () => {
  const { rerender } = render(pane());
  await decode(imageFor("duel-preview"));
  expect(visible).toHaveBeenLastCalledWith("ready");
  rerender(pane(true));
  await decode(imageFor("/image?"));
  expect(screen.getByTestId("cull-comparison-quality")).toHaveTextContent(
    "cullCompareOriginal"
  );
  rerender(pane());
  rerender(pane(true));
  expect(screen.getByTestId("cull-comparison-quality")).toHaveTextContent(
    "cullComparePreview"
  );
  await decode(imageFor("/image?"));
  expect(screen.getByTestId("cull-comparison-quality")).toHaveTextContent(
    "cullCompareOriginal"
  );
});

it("tries the authorized original after a project preview fails in Fit", async () => {
  render(pane(false, true));
  const preview = await screen.findByTestId("cull-comparison-pane");
  await waitFor(() =>
    expect(
      preview.querySelector('img[src="http://localhost/preview.jpg"]')
    ).not.toBeNull()
  );
  fireEvent.error(imageFor("/preview.jpg"));
  await decode(imageFor("/original.jpg"));
  expect(visible).toHaveBeenLastCalledWith("ready");
});

it("ignores late decoding from a previous pane after a fast switch", async () => {
  const { rerender } = render(pane());
  const old = imageFor("duel-preview");
  const late = Promise.withResolvers<void>();
  await decode(old, late.promise);
  rerender(pane(false, false, 2));
  await act(() => Promise.resolve(late.resolve()));
  expect(old.isConnected).toBe(false);
  expect(screen.queryByTestId("cull-comparison-quality")).toBeNull();
  expect(visible).toHaveBeenLastCalledWith("loading");
});

it.each([
  "gif",
  "bmp",
])("displays the %s original when the media service selects it", async (extension) => {
  const filename = `fixture.${extension}`;
  const isolatedClient = new QueryClient();
  render(
    <QueryClientProvider client={isolatedClient}>
      <CullComparisonPane
        active
        itemId={1}
        onActivate={vi.fn()}
        onChange={vi.fn()}
        onMediaState={visible}
        onScaleChange={vi.fn()}
        photo={{
          ...photo,
          filename,
          path: filename,
          duelPreviewPath: null,
          thumbnailPath: "small.webp",
        }}
        sessionId={1}
        view={FIT_COMPARISON_VIEW}
      />
    </QueryClientProvider>
  );
  await decode(imageFor("/thumbnail?"));
  const original = await waitFor(() => imageFor("/image?"));
  await decode(original);
  expect(screen.getByTestId("cull-comparison-quality")).toHaveTextContent(
    "cullCompareOriginal"
  );
  expect(
    screen
      .getByTestId("cull-comparison-pane")
      .querySelector('img[src*="/preview?"]')
  ).toBeNull();
});
