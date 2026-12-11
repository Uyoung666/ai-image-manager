import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { LibraryPhotoStatusBadge } from "@/components/LibraryPhotoStatus";
import { PhotoCard } from "@/components/PhotoCard";
import { useGalleryThumbnail } from "@/hooks/useGalleryThumbnail";
import { toGalleryThumbnailUrl } from "@/utils/local-media-url";

vi.mock("@/components/LibraryPhotoStatus", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/LibraryPhotoStatus")>();
  return {
    ...actual,
    LibraryPhotoStatusBadge: vi.fn(actual.LibraryPhotoStatusBadge),
  };
});

vi.mock("@/hooks/useGalleryThumbnail", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/useGalleryThumbnail")>();
  return { ...actual, useGalleryThumbnail: vi.fn(actual.useGalleryThumbnail) };
});
vi.mock("@/utils/local-media-url", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/utils/local-media-url")>();
  return {
    ...actual,
    toGalleryThumbnailUrl: vi.fn(actual.toGalleryThumbnailUrl),
  };
});

const PERCENTAGE_PATTERN = /%/;

describe("PhotoCard", () => {
  const baseProps = {
    filename: "test-photo.jpg",
    height: 3000,
    id: 1,
    isSelected: false,
    onClick: vi.fn(),
    onDoubleClick: vi.fn(),
    path: "C:/Photos/test-photo.jpg",
    thumbnailPath: null as string | null,
    width: 4000,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    baseProps.onClick.mockClear();
    baseProps.onDoubleClick.mockClear();
    vi.mocked(LibraryPhotoStatusBadge).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.mocked(useGalleryThumbnail).mockReset();
    vi.mocked(toGalleryThumbnailUrl).mockReset();
  });

  it("does not render image element without thumbnailPath", () => {
    const { container } = render(<PhotoCard {...baseProps} />);
    const img = container.querySelector("img");
    expect(img).not.toBeInTheDocument();
  });

  it("identifies videos by their duration or a single text label if unavailable", () => {
    const props = {
      ...baseProps,
      filename: "clip.mp4",
      mediaType: "video" as const,
      path: "C:/Photos/clip.mp4",
    };
    const { rerender } = render(<PhotoCard {...props} durationMs={10_500} />);
    expect(screen.getByText("00:10")).toHaveClass("right-2", "bottom-2");
    expect(screen.queryByRole("img", { name: "video.video" })).toBeNull();
    expect(screen.queryByText("video.video")).toBeNull();

    rerender(<PhotoCard {...props} durationMs={null} />);
    expect(screen.getByText("video.video")).toHaveClass("right-2", "bottom-2");
    expect(screen.queryByText("00:10")).toBeNull();

    rerender(
      <PhotoCard {...props} durationMs={10_500} sourceStatus="offline" />
    );
    expect(screen.getByText("00:10")).toHaveClass("right-2", "bottom-7");
    expect(screen.getByText("libraryReliability.status.offline")).toBeVisible();
  });

  it("previews a selected GIF after pointer release and stops on drag or leave", () => {
    render(
      <PhotoCard
        {...baseProps}
        animationFrameCount={3}
        filename="animation.gif"
        fileSize={2048}
        height={32}
        isSelected
        path="C:/Photos/animation.gif"
        width={32}
      />
    );
    const card = screen.getByRole("option", { selected: true });
    const preview = () => card.querySelector('img[aria-hidden="true"]');
    const pointer = (type: string, buttons = 0) =>
      fireEvent(
        card,
        Object.assign(new MouseEvent(type, { bubbles: true, buttons }), {
          pointerType: "mouse",
        })
      );
    const waitForPreview = () => act(() => vi.advanceTimersByTime(300));

    pointer("pointerover");
    waitForPreview();
    expect(preview()).toBeInTheDocument();

    pointer("pointerdown", 1);
    waitForPreview();
    expect(preview()).not.toBeInTheDocument();
    pointer("pointerup");
    waitForPreview();
    expect(preview()).toBeInTheDocument();

    fireEvent.dragStart(card, { dataTransfer: { setData: vi.fn() } });
    expect(preview()).not.toBeInTheDocument();
    pointer("pointerout");
    pointer("pointerover");
    waitForPreview();
    expect(preview()).toBeInTheDocument();
    pointer("pointerout");
    expect(preview()).not.toBeInTheDocument();
  });

  it("mounts the status badge only when the photo has a visible source or refresh status", () => {
    const { rerender } = render(<PhotoCard {...baseProps} />);
    expect(LibraryPhotoStatusBadge).not.toHaveBeenCalled();
    rerender(
      <PhotoCard
        {...baseProps}
        refreshStatus="ready"
        sourceStatus="available"
      />
    );
    expect(LibraryPhotoStatusBadge).not.toHaveBeenCalled();

    for (const sourceStatus of [
      "unverified",
      "offline",
      "missing",
      "inaccessible",
    ] as const) {
      vi.mocked(LibraryPhotoStatusBadge).mockClear();
      rerender(<PhotoCard {...baseProps} sourceStatus={sourceStatus} />);
      expect(LibraryPhotoStatusBadge).toHaveBeenCalled();
    }
    for (const refreshStatus of ["pending", "failed"] as const) {
      vi.mocked(LibraryPhotoStatusBadge).mockClear();
      rerender(
        <PhotoCard
          {...baseProps}
          refreshStatus={refreshStatus}
          sourceStatus="available"
        />
      );
      expect(LibraryPhotoStatusBadge).toHaveBeenCalled();
    }
  });

  it("acknowledges a cached image only during committed effects under StrictMode", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(
      true
    );
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
      512
    );
    vi.mocked(toGalleryThumbnailUrl).mockReturnValue("http://gallery/1/256");
    const onDisplayed = vi.fn();
    vi.mocked(useGalleryThumbnail).mockReturnValue({
      ref: { current: null },
      url: "http://gallery/1/256",
      failed: false,
      onDisplayed,
    });
    render(
      <StrictMode>
        <PhotoCard {...baseProps} />
      </StrictMode>
    );
    expect(screen.getByRole("img", { name: "test-photo.jpg" })).toHaveAttribute(
      "data-load-state",
      "loaded"
    );
    // StrictMode commits the mount effect twice; replaying state calculations
    // must not send another acknowledgment that could release a newer request.
    expect(onDisplayed).toHaveBeenCalledTimes(2);
  });

  it("keeps an offline cache-missing card identifiable and openable without a futile retry", () => {
    vi.mocked(toGalleryThumbnailUrl).mockReturnValue("http://gallery/1/256");
    vi.mocked(useGalleryThumbnail).mockReturnValue({
      ref: { current: null },
      url: "",
      failed: true,
      onDisplayed: vi.fn(),
    });
    render(<PhotoCard {...baseProps} sourceStatus="offline" />);
    expect(
      screen.getByText("libraryReliability.status.offline")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "retry" })
    ).not.toBeInTheDocument();
    fireEvent.doubleClick(screen.getByRole("option"));
    expect(baseProps.onDoubleClick).toHaveBeenCalledWith(1);
    fireEvent.keyDown(screen.getByRole("option"), { key: " " });
    expect(baseProps.onClick).toHaveBeenCalledWith(1, expect.anything());
  });

  it("clears a failed placeholder only after a rebound managed resource succeeds", () => {
    vi.mocked(toGalleryThumbnailUrl).mockReturnValue("http://gallery/1/256");
    const thumbnail = {
      ref: { current: null },
      url: "",
      failed: true,
      onDisplayed: vi.fn(),
    };
    const hook = vi.mocked(useGalleryThumbnail).mockReturnValue(thumbnail);
    const { rerender } = render(<PhotoCard {...baseProps} />);
    expect(screen.getByRole("button", { name: "retry" })).toBeInTheDocument();

    hook.mockReturnValue({ ...thumbnail, failed: false });
    rerender(<PhotoCard {...baseProps} path="C:/Photos/rebound.jpg" />);
    expect(screen.getByRole("button", { name: "retry" })).toBeInTheDocument();

    hook.mockReturnValue({
      ...thumbnail,
      url: "http://gallery/1/256?v=source-1",
      failed: false,
    });
    rerender(
      <PhotoCard
        {...baseProps}
        path="C:/Photos/rebound.jpg"
        thumbnailVersion="new-source"
      />
    );
    expect(screen.queryByRole("button", { name: "retry" })).toBeNull();
    expect(screen.getByRole("img", { name: "test-photo.jpg" })).toHaveAttribute(
      "src",
      "http://gallery/1/256?v=source-1"
    );
  });

  it("can disable photo dragging for collection views", () => {
    const { container } = render(<PhotoCard {...baseProps} disableDrag />);
    const card = container.querySelector("[data-photo-id]");
    expect(card).toHaveAttribute("draggable", "false");
  });

  it("renders filename in overlay", () => {
    render(<PhotoCard {...baseProps} />);
    expect(screen.getByText("test-photo.jpg")).toBeInTheDocument();
  });

  it("shows dimensions in overlay", () => {
    render(<PhotoCard {...baseProps} />);
    expect(screen.getByText("4000 × 3000")).toBeInTheDocument();
  });

  it("calls onClick after the double-click window expires", () => {
    render(<PhotoCard {...baseProps} />);
    const card = screen.getByText("test-photo.jpg").closest("[class*='group']");
    expect(card).not.toBeNull();
    if (!card) {
      return;
    }
    fireEvent.click(card);
    expect(baseProps.onClick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(250);
    expect(baseProps.onClick).toHaveBeenCalled();
  });

  it("cancels the pending single click when double-clicked", () => {
    render(<PhotoCard {...baseProps} />);
    const card = screen.getByText("test-photo.jpg").closest("[class*='group']");
    expect(card).not.toBeNull();
    if (!card) {
      return;
    }

    fireEvent.click(card, { detail: 1 });
    fireEvent.click(card, { detail: 2 });
    fireEvent.doubleClick(card);
    vi.advanceTimersByTime(250);

    expect(baseProps.onClick).not.toHaveBeenCalled();
    expect(baseProps.onDoubleClick).toHaveBeenCalledTimes(1);
  });

  it("shows selection indicator when selected", () => {
    render(<PhotoCard {...baseProps} isSelected={true} />);
    const svg = document.querySelector("svg[viewBox='0 0 12 12']");
    expect(svg).toBeInTheDocument();
  });

  it("leaves plain Space on a selected card for quick preview", () => {
    render(<PhotoCard {...baseProps} isSelected />);
    const card = screen.getByRole("option");

    expect(fireEvent.keyDown(card, { key: " " })).toBe(true);
    expect(baseProps.onClick).not.toHaveBeenCalled();

    expect(fireEvent.keyDown(card, { key: " ", ctrlKey: true })).toBe(false);
    expect(baseProps.onClick).toHaveBeenCalledExactlyOnceWith(
      1,
      expect.objectContaining({ ctrlKey: true })
    );
  });

  it("lets Space activate the selected card's favorite button without opening preview", async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    const onToggleFavorite = vi.fn();
    const onGalleryKeyDown = vi.fn();
    window.addEventListener("keydown", onGalleryKeyDown);
    onTestFinished(() =>
      window.removeEventListener("keydown", onGalleryKeyDown)
    );
    render(
      <PhotoCard
        {...baseProps}
        isSelected
        onToggleFavorite={onToggleFavorite}
      />
    );
    act(() => screen.getByRole("button", { name: "favorite" }).focus());

    await user.keyboard(" ");

    expect(onToggleFavorite).toHaveBeenCalledExactlyOnceWith(1);
    expect(onGalleryKeyDown).not.toHaveBeenCalled();
    expect(baseProps.onClick).not.toHaveBeenCalled();
  });

  it("shows the recently viewed marker without selecting the card", () => {
    render(<PhotoCard {...baseProps} recentlyViewed />);

    const marker = screen.getByRole("status");
    expect(marker).toHaveTextContent("刚刚浏览");
    expect(marker).toHaveAttribute("data-recently-viewed", "true");
    expect(screen.getByRole("option")).not.toHaveAttribute(
      "aria-selected",
      "true"
    );
  });

  it("limits the recently viewed highlight to the pulse window", () => {
    render(
      <PhotoCard
        {...baseProps}
        recentlyViewed
        recentlyViewedPulseActive
        recentlyViewedPulseKey={1}
      />
    );

    const card = screen.getByRole("option");
    expect(card).toHaveClass("photo-card-recently-viewed-pulse");

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    expect(card).not.toHaveClass("photo-card-recently-viewed-pulse");
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("uses thumbnailPath as src when provided", () => {
    render(
      <PhotoCard
        {...baseProps}
        thumbnailPath="C:/AppData/thumbnails/abc123.jpg"
        thumbnailSmallPath="C:/AppData/thumbnails/small123.webp"
      />
    );
    const img = document.querySelector("img");
    expect(img?.alt).toBe("test-photo.jpg");
    expect(img?.src).toContain("local-media://");
    expect(img?.srcset).toContain("256w");
    expect(img?.srcset).toContain("512w");
  });

  it("keeps an inline selection outline inside the card bounds", () => {
    render(
      <PhotoCard {...baseProps} isSelected={true} selectionInset={true} />
    );
    const card = screen.getByText("test-photo.jpg").closest("[data-photo-id]");
    expect(card).toHaveClass("ring-inset");
    expect(card).not.toHaveClass("ring-offset-1");
  });

  it("reveals a thumbnail only after its image load event", () => {
    render(
      <PhotoCard
        {...baseProps}
        thumbnailPath="C:/AppData/thumbnails/abc123.jpg"
      />
    );
    const img = screen.getByRole("img", { name: "test-photo.jpg" });
    expect(img).toHaveAttribute("data-load-state", "loading");
    expect(img).toHaveClass("opacity-0");

    fireEvent.load(img);

    expect(img).toHaveAttribute("data-load-state", "loaded");
    expect(img).toHaveClass("opacity-100");
    expect(img).toHaveClass("transition-opacity");
  });

  it("reveals an already cached thumbnail before waiting for another load event", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(
      true
    );
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
      512
    );

    render(
      <PhotoCard
        {...baseProps}
        thumbnailPath="C:/AppData/thumbnails/abc123.jpg"
      />
    );

    const img = screen.getByRole("img", { name: "test-photo.jpg" });
    expect(img).toHaveAttribute("data-load-state", "loaded");
    expect(img).toHaveClass("opacity-100");
    expect(img).toHaveClass("transition-none");
    expect(img).not.toHaveClass("transition-opacity");
    fireEvent.load(img);
    expect(img).toHaveClass("transition-none");
  });

  it("reveals a cached thumbnail when its virtualized image is mounted again", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(
      true
    );
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
      512
    );
    const props = {
      ...baseProps,
      thumbnailPath: "C:/AppData/thumbnails/abc123.jpg",
    };
    const { rerender } = render(<PhotoCard {...props} renderImage={false} />);

    rerender(<PhotoCard {...props} renderImage />);

    const img = screen.getByRole("img", { name: "test-photo.jpg" });
    expect(img).toHaveAttribute("data-load-state", "loaded");
    expect(img).toHaveClass("opacity-100");
    expect(img).toHaveClass("transition-none");
  });

  it("waits for a cold thumbnail after its previously loaded image is remounted", () => {
    const complete = vi
      .spyOn(HTMLImageElement.prototype, "complete", "get")
      .mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
      512
    );
    const props = {
      ...baseProps,
      thumbnailPath: "C:/AppData/thumbnails/abc123.jpg",
    };
    const { rerender } = render(<PhotoCard {...props} />);
    expect(screen.getByRole("img", { name: "test-photo.jpg" })).toHaveClass(
      "transition-none"
    );

    complete.mockReturnValue(false);
    rerender(<PhotoCard {...props} renderImage={false} />);
    rerender(<PhotoCard {...props} renderImage />);

    const img = screen.getByRole("img", { name: "test-photo.jpg" });
    expect(img).toHaveAttribute("data-load-state", "loading");
    expect(img).toHaveClass("opacity-0");
    fireEvent.load(img);
    expect(img).toHaveClass("opacity-100");
    expect(img).toHaveClass("transition-opacity");
  });

  it("resets the reveal when a responsive thumbnail source changes", () => {
    const complete = vi
      .spyOn(HTMLImageElement.prototype, "complete", "get")
      .mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
      512
    );
    const props = {
      ...baseProps,
      thumbnailPath: "C:/AppData/thumbnails/abc123.jpg",
      thumbnailSmallPath: "C:/AppData/thumbnails/small123.webp",
    };
    const { rerender } = render(<PhotoCard {...props} />);
    const img = screen.getByRole("img", { name: "test-photo.jpg" });
    expect(img).toHaveClass("transition-none");

    complete.mockReturnValue(false);
    rerender(
      <PhotoCard
        {...props}
        thumbnailSmallPath="C:/AppData/thumbnails/small456.webp"
      />
    );

    expect(img).toHaveAttribute("data-load-state", "loading");
    expect(img).toHaveClass("opacity-0");
    fireEvent.load(img);
    expect(img).toHaveClass("opacity-100");
    expect(img).toHaveClass("transition-opacity");
  });

  it("waits for the replacement thumbnail when its URL changes", () => {
    const { rerender } = render(
      <PhotoCard
        {...baseProps}
        thumbnailPath="C:/AppData/thumbnails/abc123.jpg"
      />
    );
    fireEvent.load(screen.getByRole("img", { name: "test-photo.jpg" }));

    rerender(
      <PhotoCard
        {...baseProps}
        thumbnailPath="C:/AppData/thumbnails/abc456.jpg"
      />
    );

    const img = screen.getByRole("img", { name: "test-photo.jpg" });
    expect(img).toHaveAttribute("data-load-state", "loading");
    expect(img).toHaveClass("opacity-0");
    fireEvent.load(img);
    expect(img).toHaveClass("opacity-100");
  });

  it("does not reveal a completed image whose thumbnail failed to decode", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(
      true
    );
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
      0
    );

    render(
      <PhotoCard
        {...baseProps}
        thumbnailPath="C:/AppData/thumbnails/abc123.jpg"
      />
    );

    const img = screen.getByRole("img", { name: "test-photo.jpg" });
    expect(img).toHaveAttribute("data-load-state", "loading");
    expect(img).toHaveClass("opacity-0");
  });

  it("does not render image element when renderImage is false", () => {
    render(
      <PhotoCard
        {...baseProps}
        renderImage={false}
        thumbnailPath="C:/AppData/thumbnails/abc123.jpg"
      />
    );
    const img = document.querySelector("img");
    expect(img).not.toBeInTheDocument();
  });

  it("highlights search query in text", () => {
    render(<PhotoCard {...baseProps} searchQuery="photo" />);
    const mark = document.querySelector("mark");
    expect(mark).toBeInTheDocument();
    expect(mark?.textContent).toBe("photo");
  });

  it("labels a color result with color closeness instead of generic confidence", () => {
    render(<PhotoCard {...baseProps} match={{ kind: "color", score: 0.5 }} />);
    expect(screen.getByText("色彩接近度 50%")).toBeInTheDocument();
  });

  it("labels semantic results without presenting raw cosine as a percentage", () => {
    render(
      <PhotoCard {...baseProps} match={{ kind: "semantic", score: 0.73 }} />
    );
    expect(screen.getByText("语义匹配")).toBeInTheDocument();
  });

  it("labels exact tag matches without a percentage", () => {
    render(
      <PhotoCard {...baseProps} match={{ kind: "exact", source: "tag" }} />
    );
    expect(screen.getByText("标签命中")).toBeInTheDocument();
    expect(screen.queryByText(PERCENTAGE_PATTERN)).not.toBeInTheDocument();
  });

  it("labels an automatic tag source in pure tag-filter results", () => {
    render(
      <PhotoCard {...baseProps} match={{ kind: "tagFilter", origin: "auto" }} />
    );
    expect(screen.getByText("AI 标签")).toBeInTheDocument();
  });

  it("labels semantic results with a percentage normalized to the top match", () => {
    render(
      <PhotoCard
        {...baseProps}
        match={{ kind: "semantic", score: 0.73 }}
        semanticTopSimilarity={0.8}
      />
    );
    expect(screen.getByText("语义匹配 91%")).toBeInTheDocument();
  });

  it("falls back to the plain semantic label when top similarity is absent", () => {
    render(
      <PhotoCard
        {...baseProps}
        match={{ kind: "semantic", score: 0.73 }}
        semanticTopSimilarity={0}
      />
    );
    expect(screen.getByText("语义匹配")).toBeInTheDocument();
  });

  it("keeps the tag source visible when a hybrid result has a semantic score", () => {
    render(
      <PhotoCard
        {...baseProps}
        match={{
          kind: "hybrid",
          evidence: ["semantic", "tag"],
          tagNames: ["海边"],
          tagOrigin: "auto",
          exactTags: [{ name: "海边", origin: "auto", userConfirmed: false }],
          score: 0.6,
        }}
        semanticTopSimilarity={0.8}
      />
    );
    expect(screen.getByText("AI 标签 + 语义")).toBeInTheDocument();
    expect(screen.queryByText("语义匹配 75%")).not.toBeInTheDocument();
  });

  it("keeps the plain hybrid label when a hybrid result has no semantic score", () => {
    render(
      <PhotoCard
        {...baseProps}
        match={{ kind: "hybrid", evidence: ["tag"], tagNames: ["海边"] }}
        semanticTopSimilarity={0.8}
      />
    );
    expect(screen.getByText("标签命中")).toBeInTheDocument();
  });
});
