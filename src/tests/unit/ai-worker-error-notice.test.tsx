import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AiProgressBar } from "@/components/AiProgressBar";

const { getProgress, start, unsubscribe } = vi.hoisted(() => ({
  getProgress: vi.fn(),
  start: vi.fn().mockResolvedValue({ started: true }),
  unsubscribe: vi.fn(),
}));

vi.mock("@/actions/ai", () => ({
  aiActions: {
    getProgress,
    getStatus: vi.fn().mockResolvedValue(null),
    onProgress: () => unsubscribe,
    start,
  },
}));

it.each([
  ["runtime", "aiRuntimeUnavailable"],
  ["memory", "aiMemoryUnavailable"],
])("shows a localized %s hint and the manual retry action", async (errorCode, hint) => {
  start.mockClear();
  unsubscribe.mockClear();
  getProgress.mockResolvedValue({
    phase: "error",
    isActive: false,
    errorCode,
    error: "internal allocator or DLL error",
  });
  const view = render(<AiProgressBar />);
  await screen.findByText(hint);
  expect(screen.queryByText("aiMirrorHint")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "aiRetry" }));
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});
