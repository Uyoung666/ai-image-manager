import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CullResult } from "@/components/CullResult";
import { TooltipProvider } from "@/components/ui/tooltip";

const actions = vi.hoisted(() => ({
  ensureDuelPreview: vi.fn(async () => ({ strategy: "use_original" })),
  updatePhotoStatus: vi.fn(async () => ({ success: true })),
  batchUpdatePhotoStatus: vi.fn(async () => ({ success: true })),
}));

vi.mock("@/actions/cull", () => ({ cullActions: actions }));
vi.mock("@/utils/http-port", () => ({
  getHttpPortSync: () => 45_678,
}));
vi.mock("@/actions/photo-listing", () => ({ photoListingActions: {} }));
vi.mock("@/actions/photo-operations", () => ({ photoOperationActions: {} }));
vi.mock("@/actions/shooting-projects", () => ({ shootingProjectActions: {} }));
vi.mock("@/ipc/manager", () => ({ ipc: {} }));
vi.mock("@/components/PhotoLightbox", () => ({ PhotoLightbox: () => null }));
vi.mock("@/components/AddToAlbumDialog", () => ({
  AddToAlbumDialog: () => null,
}));
vi.mock("@/components/ExportDialog", () => ({ ExportDialog: () => null }));
vi.mock("@/components/ZoomableImage", () => ({ ZoomableImage: () => null }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 80,
    measureElement: () => undefined,
    scrollToIndex: () => undefined,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 80,
      })),
  }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      key === "photosSelected" ? `Selected: ${options?.count}` : key,
  }),
}));

const KEEP_REFERENCE = /cullCompareReference.*cullCompareKeepPhoto/;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
});
afterEach(() => vi.unstubAllGlobals());

async function decodeReference(dialog: HTMLElement) {
  const pane = within(dialog).getAllByTestId("cull-comparison-pane")[0];
  await waitFor(() => expect(pane.querySelector("img")).not.toBeNull());
  const photo = pane.querySelector("img");
  if (!photo) {
    throw new Error("Reference failed to load");
  }
  Object.defineProperties(photo, {
    decode: { value: () => Promise.resolve() },
    naturalWidth: { value: 100 },
    naturalHeight: { value: 100 },
  });
  await act(() => Promise.resolve(fireEvent.load(photo)));
}

function mount(view: string, count: number) {
  vi.clearAllMocks();
  localStorage.setItem("cull.resultView", view);
  const photos = Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    comparisons: 0,
    rating: 1500 - index,
    wins: 0,
    losses: 0,
    status: "pending" as "pending" | "kept" | "rejected",
    photo: {
      id: index + 11,
      filename: `photo-${index}.webp`,
      path: `photo-${index}.webp`,
      thumbnailPath: null,
      fileDate: null,
      fileSize: 200,
      format: "webp",
      width: 100,
      height: 100,
      isIndexed: true,
      isFavorite: false,
    },
  }));
  const client = new QueryClient();
  function Results() {
    const [revision, setRevision] = useState(0);
    return (
      <CullResult
        onUpdate={() => setRevision((value) => value + 1)}
        session={{
          id: 1,
          mode: "duel",
          name: "Synthetic results",
          items: photos.map((item) =>
            revision && item.id === 1 ? { ...item, status: "kept" } : item
          ),
        }}
      />
    );
  }
  const { container } = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <Results />
      </TooltipProvider>
    </QueryClientProvider>
  );
  fireEvent.click(screen.getByRole("combobox", { name: "cullFilterStatus" }));
  fireEvent.click(screen.getByRole("option", { name: "cullBatchPending" }));
  for (const checkbox of screen.getAllByRole("checkbox")) {
    fireEvent.click(checkbox);
  }
  return container.firstElementChild;
}

it.each([
  "gallery",
  "list",
])("limits batch rejection to visible selections in %s", async (view) => {
  mount(view, 3);
  const trigger = screen.getByRole("button", { name: "cullFreeCompareCount" });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog");
  expect(
    within(dialog).getByRole("button", { name: KEEP_REFERENCE })
  ).toBeDisabled();
  await decodeReference(dialog);
  await waitFor(() => {
    const pane = within(dialog).getAllByTestId("cull-comparison-pane")[0];
    expect(pane.querySelector("img")?.getAttribute("src")).toContain(
      "/image?path=photo-0.webp"
    );
  });
  await act(() =>
    Promise.resolve().then(() =>
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: KEEP_REFERENCE,
        })
      )
    )
  );
  await waitFor(() =>
    expect(actions.updatePhotoStatus).toHaveBeenCalledWith({
      sessionId: 1,
      photoId: 1,
      status: "kept",
    })
  );
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Selected: 2")).toBeInTheDocument();
  await act(() =>
    Promise.resolve().then(() =>
      fireEvent.click(screen.getByRole("button", { name: "cullBatchReject" }))
    )
  );
  expect(actions.batchUpdatePhotoStatus).toHaveBeenCalledWith({
    sessionId: 1,
    photoIds: [2, 3],
    status: "rejected",
  });
  expect(screen.queryByRole("button", { name: "cullBatchReject" })).toBeNull();
});

it("restores focus to the results if the compare button disappears", async () => {
  const results = mount("gallery", 2);
  fireEvent.click(screen.getByRole("button", { name: "cullFreeCompare" }));
  const dialog = await screen.findByRole("dialog");
  expect(
    within(dialog).getByRole("button", { name: KEEP_REFERENCE })
  ).toBeDisabled();
  await decodeReference(dialog);
  await act(() =>
    Promise.resolve().then(() =>
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: KEEP_REFERENCE,
        })
      )
    )
  );
  await waitFor(() =>
    expect(actions.updatePhotoStatus).toHaveBeenCalledTimes(1)
  );
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    screen.getByRole("button", { name: "cullFreeCompare" })
  ).toBeDisabled();
  await waitFor(() => expect(results).toHaveFocus());
});

it("restores stable focus when the keep completes after Escape", async () => {
  const results = mount("gallery", 2);
  let acknowledge!: (result: { success: boolean }) => void;
  actions.updatePhotoStatus.mockReturnValueOnce(
    new Promise((resolve) => {
      acknowledge = resolve;
    })
  );
  const trigger = screen.getByRole("button", { name: "cullFreeCompare" });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog");
  await decodeReference(dialog);
  await waitFor(() =>
    expect(
      within(dialog).getByRole("button", { name: KEEP_REFERENCE })
    ).toBeEnabled()
  );
  fireEvent.click(within(dialog).getByRole("button", { name: KEEP_REFERENCE }));
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(() => Promise.resolve().then(() => acknowledge({ success: true })));
  await waitFor(() => expect(results).toHaveFocus());
  expect(trigger).toBeDisabled();
});
