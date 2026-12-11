import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import i18n from "@/localization/i18n";
import { countMedia, deleteTarget, mediaCount } from "@/utils/media-labels";

vi.unmock("react-i18next");

const items = [
  { id: 1, filename: "photo.jpg" },
  { id: 2, mediaType: "video" as const },
  { id: 3, filename: "still.GIF", animationFrameCount: 1 },
  { id: 4, format: "gif", animationFrameCount: 8 },
  { id: 5, path: "unknown.gif" },
  { id: 6, mediaType: "video" as const },
];

describe("media operation labels", () => {
  it.each([
    [[1], "这张照片"],
    [[2], "这个视频"],
    [[3], "这个 GIF"],
    [[4], "这个 GIF"],
    [[5], "这个 GIF"],
    [[2, 6], "2 个视频"],
    [[3, 4, 5], "3 个 GIF"],
    [[1, 2, 5], "所选 3 项（1 张照片、1 个视频、1 个 GIF）"],
    [[1, 100], "2 项"],
  ] as const)("describes the exact pending IDs %j", (ids, expected) => {
    expect(deleteTarget(i18n.getFixedT("zh"), countMedia(items, ids))).toBe(
      expected
    );
  });

  it("counts only successful IDs with correct English plurals", () => {
    expect(
      mediaCount(i18n.getFixedT("en"), countMedia(items, [1, 2, 3, 4, 4]), true)
    ).toBe("1 photo, 1 video, 2 GIFs");
  });

  it("explains mixed deletion while keeping the recovery period", async () => {
    await i18n.changeLanguage("zh");
    render(
      <ConfirmDeleteDialog
        ids={[1, 2, 3]}
        items={items}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        open
      />
    );
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("1 张照片、1 个视频、1 个 GIF");
    expect(dialog).toHaveTextContent("30 天内可恢复");
  });
});
