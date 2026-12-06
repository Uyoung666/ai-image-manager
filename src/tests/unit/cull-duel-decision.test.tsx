import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useLayoutEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CullDuel } from "@/components/CullDuel";
import { TooltipProvider } from "@/components/ui/tooltip";

const actions = vi.hoisted(() => ({
  getNextPair: vi.fn(),
  getPhotoExif: vi.fn(async () => null),
  submitComparison: vi.fn(),
  recordSkip: vi.fn(),
  undoLastAction: vi.fn(),
  panesReady: true,
}));

vi.mock("@/actions/cull", () => ({ cullActions: actions }));
vi.mock("@/components/CullComparisonPane", () => ({
  CullComparisonPane: ({
    onMediaState,
  }: {
    onMediaState: (state: "ready") => void;
  }) => {
    useLayoutEffect(() => {
      if (actions.panesReady) {
        onMediaState("ready");
      }
    }, [onMediaState]);
    return null;
  },
  cullComparisonIdentity: (id: number) => ({
    id,
    width: 200,
    height: 100,
    revision: "",
  }),
}));

const PICK_RIGHT = /cullPickRight/;
const DRAW = /cullDraw/;

const pair = {
  done: false,
  stats: { total: 2, completed: 0, remaining: 2 },
  pair: [1, 2].map((id) => ({
    sessionPhotoId: id,
    photo: { id, filename: `photo-${id}.jpg` },
  })),
};

function renderDuel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <CullDuel
          onMutationSuccess={() => undefined}
          session={{
            id: 1,
            status: "active",
            mode: "duel",
            totalPhotos: 2,
            completedComparisons: 0,
          }}
        />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

describe("PK decisions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actions.panesReady = true;
    actions.getNextPair.mockResolvedValue(pair);
    actions.submitComparison.mockResolvedValue({});
    actions.recordSkip.mockResolvedValue({ success: true });
    actions.undoLastAction.mockResolvedValue({ success: true });
  });

  it("accepts only one input until the next pair arrives, even for a rematch", async () => {
    const decision = Promise.withResolvers();
    const nextPair = Promise.withResolvers<typeof pair>();
    actions.submitComparison.mockReturnValueOnce(decision.promise);
    actions.getNextPair
      .mockResolvedValueOnce(pair)
      .mockReturnValueOnce(nextPair.promise);
    renderDuel();
    const right = await screen.findByRole("button", { name: PICK_RIGHT });
    const draw = screen.getByRole("button", { name: DRAW });
    act(() => {
      fireEvent.keyDown(document, { key: "ArrowLeft" });
      fireEvent.keyDown(document, { key: "ArrowRight" });
      fireEvent.click(right);
      fireEvent.click(draw);
      fireEvent.keyDown(document, { key: "ArrowDown" });
    });
    await waitFor(() =>
      expect(actions.submitComparison).toHaveBeenCalledTimes(1)
    );
    expect(actions.submitComparison).toHaveBeenLastCalledWith({
      sessionId: 1,
      winnerId: 1,
      loserId: 2,
    });
    expect(actions.recordSkip).not.toHaveBeenCalled();

    await act(async () => decision.resolve({}));
    await waitFor(() => expect(actions.getNextPair).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(document, { key: "ArrowRight" });
    fireEvent.click(right);
    expect(actions.submitComparison).toHaveBeenCalledTimes(1);

    await act(async () => nextPair.resolve(pair));
    await waitFor(() => expect(right).toBeEnabled());
    fireEvent.click(right);
    await waitFor(() =>
      expect(actions.submitComparison).toHaveBeenCalledTimes(2)
    );
    expect(actions.submitComparison).toHaveBeenLastCalledWith({
      sessionId: 1,
      winnerId: 2,
      loserId: 1,
    });
  });

  it("allows skipping while the photos still load and blocks win and draw", async () => {
    actions.panesReady = false;
    renderDuel();
    const right = await screen.findByRole("button", { name: PICK_RIGHT });
    expect(right).toBeDisabled();
    expect(screen.getByRole("button", { name: DRAW })).toBeDisabled();
    fireEvent.keyDown(document, { key: "ArrowRight" });
    fireEvent.keyDown(document, { key: "d" });
    expect(actions.submitComparison).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "ArrowDown" });
    await waitFor(() => expect(actions.recordSkip).toHaveBeenCalledTimes(1));
  });

  it("traps keyboard input in help and returns focus on Escape", async () => {
    renderDuel();
    const help = await screen.findByRole("button", {
      name: "keyboardHelpTitle",
    });
    help.focus();
    fireEvent.keyDown(help, { key: "?" });
    const dialog = await screen.findByRole("dialog", { name: "cullShortcuts" });
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    fireEvent.keyDown(dialog, { key: "d" });
    expect(actions.submitComparison).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(help).toHaveFocus());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lets the same pair retry after a rejected skip and a failed decision", async () => {
    actions.recordSkip.mockResolvedValueOnce({
      success: false,
      reason: "unavailable",
    });
    actions.submitComparison.mockRejectedValueOnce(new Error("write failed"));
    renderDuel();
    const right = await screen.findByRole("button", { name: PICK_RIGHT });
    fireEvent.keyDown(document, { key: "ArrowDown" });
    await waitFor(() => expect(actions.recordSkip).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(right).toBeEnabled());
    expect(screen.queryByText("cullCompareSkipped")).toBeNull();
    expect(actions.getNextPair).toHaveBeenCalledTimes(1);

    fireEvent.click(right);
    await waitFor(() =>
      expect(actions.submitComparison).toHaveBeenCalledTimes(1)
    );
    await waitFor(() => expect(right).toBeEnabled());
    fireEvent.click(right);
    await waitFor(() =>
      expect(actions.submitComparison).toHaveBeenCalledTimes(2)
    );
  });
});
