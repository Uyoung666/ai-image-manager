import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { photoListingActions } from "@/actions/photo-listing";
import type { SearchSuggestion } from "@/components/search-bar-utils";
import { SearchStarterGallery } from "@/features/search-bar/SearchStarterGallery";
import { canHoverGif, useGifHover } from "@/hooks/use-gif-hover";
import { setGifPreference } from "@/hooks/use-gif-preferences";
import type { Photo } from "@/types/photo";

vi.mock("@/actions/photo-listing", () => ({
  photoListingActions: { byIds: vi.fn() },
}));
vi.mock("@/hooks/useGalleryThumbnail", () => ({
  useGalleryThumbnail: ({ id }: { id: number }) => ({
    url: `/thumbnail/${id}`,
    onDisplayed: vi.fn(),
  }),
}));
vi.mock("@/utils/local-media-url", () => ({
  toOriginalMediaUrl: (path: string) => `/original/${path}`,
}));

const examples: SearchSuggestion[] = [
  { text: "雨天", type: "example", previewPhotoIds: [1, 3] },
  { text: "海边", type: "example", previewPhotoIds: [2, 3] },
];
const originalSelector = 'img[src^="/original/"]';
const thumbnailSelector = 'img[src^="/thumbnail/"]';

function photo(id: number, overrides?: Partial<Photo>): Photo {
  return {
    animationFrameCount: 2,
    fileSize: 128,
    filename: `${id}.gif`,
    height: 32,
    id,
    isIndexed: false,
    path: `${id}.gif`,
    sourceStatus: "available",
    thumbnailPath: null,
    width: 32,
    ...overrides,
  };
}

function advance(ms: number) {
  act(() => vi.advanceTimersByTime(ms));
}

function move(card: HTMLElement, movementX = 5, pointerType = "mouse") {
  const event = new MouseEvent("pointermove", { bubbles: true });
  Object.defineProperties(event, {
    movementX: { value: movementX },
    movementY: { value: 0 },
    pointerType: { value: pointerType },
  });
  fireEvent(card, event);
}

function displayThumbnail(card: HTMLElement) {
  const image = card.querySelector(thumbnailSelector);
  if (!image) {
    throw new Error("Expected a managed thumbnail");
  }
  fireEvent.load(image);
  return image;
}

async function renderGallery() {
  const props = {
    examples,
    loading: false,
    onHighlight: vi.fn(),
    onSelect: vi.fn(),
    refreshCount: 0,
    status: "ready",
    suggestionIndex: -1,
  };
  const view = render(<SearchStarterGallery {...props} />);
  await act(async () => undefined);
  return {
    ...view,
    props,
    first: screen.getByRole("option", { name: "雨天" }),
    second: screen.getByRole("option", { name: "海边" }),
  };
}

describe("search starter GIF preview", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        private readonly notify: IntersectionObserverCallback;

        constructor(notify: IntersectionObserverCallback) {
          this.notify = notify;
        }

        observe() {
          this.notify(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
          );
        }

        disconnect = vi.fn();
      }
    );
    vi.mocked(photoListingActions.byIds)
      .mockReset()
      .mockResolvedValue([
        photo(2),
        photo(3, { animationFrameCount: 1 }),
        photo(1),
      ]);
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("batches metadata and plays only the actively hovered cover after 300 ms", async () => {
    const { container, first, second, props, rerender } = await renderGallery();
    expect(photoListingActions.byIds).toHaveBeenCalledExactlyOnceWith([
      1, 3, 2,
    ]);
    displayThumbnail(first);
    displayThumbnail(second);
    expect(first).toHaveAccessibleDescription("animatedGif");
    fireEvent.focus(first);
    move(first, 0);
    move(first, 5, "pen");
    advance(300);
    expect(container.querySelector(originalSelector)).toBeNull();

    move(first);
    advance(299);
    move(first);
    expect(container.querySelector(originalSelector)).toBeNull();
    advance(1);
    const firstPreview = first.querySelector(originalSelector);
    expect(firstPreview).toHaveAttribute("src", "/original/1.gif");
    expect(firstPreview).toHaveClass("opacity-0");
    if (firstPreview) {
      fireEvent.load(firstPreview);
    }
    expect(firstPreview).not.toHaveClass("opacity-0");

    rerender(<SearchStarterGallery {...props} suggestionIndex={1} />);
    move(second);
    expect(container.querySelector(originalSelector)).toBeNull();
    advance(300);
    expect(second.querySelector(originalSelector)).toHaveAttribute(
      "src",
      "/original/2.gif"
    );
    expect(photoListingActions.byIds).toHaveBeenCalledTimes(1);
    fireEvent.pointerLeave(second);
    expect(container.querySelector(originalSelector)).toBeNull();
  });

  it.each([
    "keydown",
    "compositionstart",
    "input",
    "scroll",
    "blur",
  ])("cancels a pending hover on %s", async (type) => {
    const { container, first } = await renderGallery();
    displayThumbnail(first);
    move(first);
    advance(299);
    fireEvent(window, new Event(type));
    advance(1);
    expect(container.querySelector(originalSelector)).toBeNull();
  });

  it("keeps the thumbnail on GIF failure and switches metadata with the actual fallback", async () => {
    const { first, props } = await renderGallery();
    const thumbnail = displayThumbnail(first);
    move(first);
    advance(300);
    const preview = first.querySelector(originalSelector);
    if (preview) {
      fireEvent.error(preview);
    }
    move(first);
    advance(300);
    expect(first.querySelector(originalSelector)).toBeNull();
    expect(thumbnail).toBeInTheDocument();

    fireEvent.error(thumbnail);
    expect(displayThumbnail(first)).toHaveAttribute("src", "/thumbnail/3");
    expect(first).not.toHaveAccessibleDescription();
    move(first);
    advance(300);
    expect(first.querySelector(originalSelector)).toBeNull();
    fireEvent.click(first);
    expect(props.onSelect).toHaveBeenCalledWith(examples[0]);
  });

  it("cancels playback on preference changes and when refreshing an unchanged batch", async () => {
    const { container, first, props, rerender, unmount } =
      await renderGallery();
    displayThumbnail(first);
    move(first);
    advance(300);
    expect(container.querySelector(originalSelector)).toBeInTheDocument();
    act(() => setGifPreference("hover", false));
    expect(container.querySelector(originalSelector)).toBeNull();
    expect(first).toHaveAccessibleDescription("animatedGif");
    move(first);
    advance(300);
    expect(container.querySelector(originalSelector)).toBeNull();

    act(() => setGifPreference("hover", true));
    move(first);
    advance(299);
    rerender(<SearchStarterGallery {...props} refreshCount={1} />);
    await act(async () => undefined);
    advance(1);
    expect(container.querySelector(originalSelector)).toBeNull();
    expect(photoListingActions.byIds).toHaveBeenCalledTimes(2);
    move(first);
    unmount();
    advance(300);
    expect(container.querySelector(originalSelector)).toBeNull();
  });

  it("ignores stale batch metadata and keeps the static preview when metadata is missing", async () => {
    const previous = Promise.withResolvers<Photo[]>();
    vi.mocked(photoListingActions.byIds)
      .mockReturnValueOnce(previous.promise)
      .mockRejectedValueOnce(new Error("Metadata unavailable"));
    const { first, props, rerender } = await renderGallery();
    const thumbnail = displayThumbnail(first);
    rerender(<SearchStarterGallery {...props} refreshCount={1} />);
    await act(async () => {
      previous.resolve([photo(1)]);
      await previous.promise;
    });
    expect(first).not.toHaveAccessibleDescription();
    move(first);
    advance(300);
    expect(first.querySelector(originalSelector)).toBeNull();
    expect(thumbnail).toBeInTheDocument();
  });

  it("shares playback with the main gallery and ignores superseded load events", async () => {
    const gallery = renderHook(() => useGifHover("/gallery.gif", true));
    act(() => gallery.result.current.start("mouse"));
    advance(300);
    const lateLoad = gallery.result.current.onLoad;
    const { first } = await renderGallery();
    displayThumbnail(first);
    move(first);
    expect(gallery.result.current.src).toBe("");
    advance(300);
    expect(first.querySelector(originalSelector)).toBeInTheDocument();
    act(() => gallery.result.current.start("mouse"));
    expect(first.querySelector(originalSelector)).toBeNull();
    advance(300);
    act(lateLoad);
    expect(gallery.result.current.ready).toBe(false);
    act(gallery.result.current.onLoad);
    expect(gallery.result.current.ready).toBe(true);
  });

  it("uses the gallery limits and excludes incomplete or unavailable originals", () => {
    const limits = photo(1, {
      animationFrameCount: 25,
      fileSize: 30 * 1024 ** 2,
      height: 2000,
      width: 2000,
    });
    expect(canHoverGif(limits)).toBe(true);
    expect(canHoverGif({ ...limits, animationFrameCount: 26 })).toBe(false);
    expect(canHoverGif({ ...limits, animationFrameCount: 1 })).toBe(false);
    expect(canHoverGif({ ...limits, fileSize: limits.fileSize + 1 })).toBe(
      false
    );
    expect(canHoverGif({ ...limits, width: 2001 })).toBe(false);
    expect(canHoverGif({ ...limits, width: 0 })).toBe(false);
    expect(canHoverGif({ ...limits, sourceStatus: "offline" })).toBe(false);
  });
});
