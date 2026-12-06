import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => {
  const liveCategoryIds = new Set(["category-1"]);
  return {
    liveCategoryIds,
    writeRows: vi.fn(),
    writeRowsValidated: vi.fn(async (
      userId: string,
      writes: unknown[],
      validate: (sqlite: unknown) => Promise<void>,
    ) => {
      await validate({});
      dependencies.writeRows(userId, writes);
    }),
    assertLiveRow: vi.fn(async (_sqlite: unknown, table: string, _userId: string, id: string) => {
      if (!dependencies.liveCategoryIds.has(id)) throw new Error(`Cannot edit missing ${table} row`);
    }),
    deterministicId: vi.fn(async () => "note-1"),
    nowIso: vi.fn(() => "2026-08-02T00:00:00.000Z"),
  };
});

vi.mock("../../src/db/ids", () => ({
  deterministicId: dependencies.deterministicId,
  naturalKeys: { cellNote: (...parts: string[]) => parts.join("|") },
}));
vi.mock("../../src/kit/db/mutations", () => ({
  assertLiveRow: dependencies.assertLiveRow,
  nowIso: dependencies.nowIso,
  writeRows: dependencies.writeRows,
  writeRowsValidated: dependencies.writeRowsValidated,
}));

import { saveCellNote } from "../../src/data/repo/cell-notes";

describe("cell-note repository boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dependencies.liveCategoryIds.clear();
    dependencies.liveCategoryIds.add("category-1");
  });

  it("persists a normalized note only for a live category", async () => {
    await saveCellNote("user-1", "2026-08", "category-1", "  Ağustos notu  ");

    expect(dependencies.writeRows).toHaveBeenCalledWith("user-1", [{
      table: "cell_notes",
      row: {
        id: "note-1",
        month: "2026-08",
        categoryId: "category-1",
        body: "Ağustos notu",
        deletedAt: null,
      },
    }]);
  });

  it("rejects a stale category before local persistence", async () => {
    await expect(saveCellNote("user-1", "2026-08", "missing", "not")).rejects.toThrow(
      "Cannot edit missing categories row",
    );

    expect(dependencies.writeRows).not.toHaveBeenCalled();
  });

  it("rejects an invalid month before local persistence", async () => {
    await expect(saveCellNote("user-1", "2026-02-31", "category-1", "not")).rejects.toThrow(
      "Invalid cell note month",
    );

    expect(dependencies.writeRows).not.toHaveBeenCalled();
  });

  it("tombstones a legacy random-id row before writing its canonical replacement", async () => {
    await saveCellNote("user-1", "2026-08", "category-1", " yeni ", { id: "legacy-note", body: "eski" });

    expect(dependencies.writeRows).toHaveBeenCalledWith("user-1", [
      {
        table: "cell_notes",
        row: {
          id: "legacy-note",
          month: "2026-08",
          categoryId: "category-1",
          body: "eski",
          deletedAt: "2026-08-02T00:00:00.000Z",
        },
      },
      {
        table: "cell_notes",
        row: { id: "note-1", month: "2026-08", categoryId: "category-1", body: "yeni", deletedAt: null },
      },
    ]);
  });

  it("uses a tombstone for an empty canonical note without duplicating its id", async () => {
    await saveCellNote("user-1", "2026-08", "category-1", "   ", { id: "note-1", body: "eski" });

    expect(dependencies.writeRows).toHaveBeenCalledWith("user-1", [{
      table: "cell_notes",
      row: {
        id: "note-1",
        month: "2026-08",
        categoryId: "category-1",
        body: "",
        deletedAt: "2026-08-02T00:00:00.000Z",
      },
    }]);
  });
});
