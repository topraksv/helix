/** The write facade's own guard: an edit's form held over a remote delete does not revive the row. */

import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/kit/db/client", () => ({}));
vi.mock("../../src/db/ids", () => ({}));

const { assertLiveRow } = await import("../../src/data/write");

describe("assertLiveRow", () => {
  it("requires an actually live row for explicit edits", async () => {
    const sqlite = { getFirstAsync: vi.fn().mockResolvedValue(null) };
    await expect(assertLiveRow(sqlite as never, "categories", "user-1", "cat-1"))
      .rejects.toThrow("Cannot edit missing categories row");
    sqlite.getFirstAsync.mockResolvedValue({ id: "cat-1" });
    await expect(assertLiveRow(sqlite as never, "categories", "user-1", "cat-1")).resolves.toBeUndefined();
  });
});
