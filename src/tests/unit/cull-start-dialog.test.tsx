import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render as renderElement,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CullStartDialog } from "@/components/CullStartDialog";
import { ipc } from "@/ipc/manager";

vi.mock("@/ipc/manager", () => ({
  ipc: {
    client: {
      cull: {
        countCullSourcePhotos: vi.fn(),
        createSession: vi.fn(),
      },
    },
  },
}));

function render(ui: ReactElement) {
  const client = new QueryClient();
  return renderElement(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>
  );
}

describe("CullStartDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates a curate session with the selected strategy", async () => {
    vi.mocked(ipc.client.cull.countCullSourcePhotos).mockResolvedValue(3);
    vi.mocked(ipc.client.cull.createSession).mockResolvedValue({
      archivedAt: null,
      completedAt: null,
      completedComparisons: 0,
      createdAt: Date.now(),
      id: 42,
      mode: "curate",
      name: "Trip",
      pkMode: "standard",
      sortStrategy: "similarity",
      status: "active",
      totalPhotos: 3,
      projectId: null,
      projectScope: null,
      projectScopeOpen: false,
    });
    const onCreated = vi.fn();
    render(
      <CullStartDialog
        defaultName="Trip"
        onClose={vi.fn()}
        onCreated={onCreated}
        open
        photoIds={[1, 2, 3]}
      />
    );

    fireEvent.click(screen.getByText("cullModeCurate"));
    fireEvent.click(screen.getByText("cullSortBySimilarity"));
    await waitFor(() => expect(screen.getByText("cullStart")).toBeEnabled());
    fireEvent.click(screen.getByText("cullStart"));

    await waitFor(() => {
      expect(ipc.client.cull.createSession).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "curate",
          photoIds: [1, 2, 3],
          sortStrategy: "similarity",
        })
      );
      expect(onCreated).toHaveBeenCalledWith(42);
    });
  });

  it("does not allow creating a PK with fewer than two eligible photos", async () => {
    vi.mocked(ipc.client.cull.countCullSourcePhotos).mockResolvedValue(1);
    render(
      <CullStartDialog
        onClose={vi.fn()}
        onCreated={vi.fn()}
        open
        photoIds={[1, 2]}
      />
    );
    await waitFor(() => expect(screen.getByText("cullStart")).toBeEnabled());
    expect(screen.getByText("cullModeDuel").closest("button")).toBeDisabled();
  });
});
