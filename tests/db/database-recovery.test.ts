import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  open: vi.fn(),
  deleteDatabase: vi.fn(),
  platform: { OS: "ios" },
  moves: [] as [string, string][],
  deletes: [] as string[],
  files: new Set<string>(),
  contents: new Map<string, string>(),
  failMove: false,
  failFiles: false,
}));

vi.mock("react-native", () => ({ Platform: harness.platform }));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: harness.open,
  deleteDatabaseAsync: harness.deleteDatabase,
}));
// Helix sets the copy aside, so the kit's rebuild and its stored flag never run.
vi.mock("../../src/kit/services/kv", () => ({ kv: {} }));
vi.mock("expo-file-system", () => {
  class Directory {
    readonly path: string;
    constructor(...parts: unknown[]) {
      this.path = parts.map((part) => part instanceof Directory ? part.path : String(part)).join("/");
    }
  }
  class File {
    readonly path: string;
    constructor(...parts: unknown[]) {
      this.path = parts.map((part) => part instanceof Directory ? part.path : String(part)).join("/");
    }
    get exists() {
      if (harness.failFiles) throw new Error("file system unavailable");
      return harness.files.has(this.path);
    }
    async move(destination: File) {
      if (harness.failMove) throw new Error("rename refused");
      harness.moves.push([this.path, destination.path]);
      harness.files.delete(this.path);
      harness.files.add(destination.path);
    }
    delete() {
      harness.deletes.push(this.path);
      harness.files.delete(this.path);
      harness.contents.delete(this.path);
    }
    writeSync(content: string) {
      if (harness.failFiles) throw new Error("file system unavailable");
      harness.files.add(this.path);
      harness.contents.set(this.path, content);
    }
    async text() { return harness.contents.get(this.path) ?? ""; }
  }
  return { Directory, File, Paths: { document: "documents" } };
});

const MARKER = "documents/helix.database-recovery.json";
const corrupt = () => Object.assign(new Error("database disk image is malformed"), { code: "SQLITE_CORRUPT" });

function fakeDatabase() {
  return {
    execAsync: vi.fn(async (_sql: string) => undefined),
    closeAsync: vi.fn(async () => undefined),
  };
}

/** Fresh copies of the client and Helix's part of it: the handle and the notice start empty. */
async function load() {
  vi.resetModules();
  return { ...await import("../../src/kit/db/client"), ...await import("../../src/parts/db-parts") };
}

describe("database corruption recovery", () => {
  beforeEach(() => {
    harness.open.mockReset();
    harness.deleteDatabase.mockReset();
    harness.platform.OS = "ios";
    harness.failMove = false;
    harness.failFiles = false;
    harness.moves.length = 0;
    harness.deletes.length = 0;
    harness.files.clear();
    harness.contents.clear();
    harness.files.add("documents/SQLite/helix.db");
    harness.files.add("documents/SQLite/helix.db-wal");
    harness.files.add("documents/SQLite/helix.db-shm");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("moves a corrupt native database aside and opens a clean handle", async () => {
    const { acknowledgeDatabaseRecoveryNotice, getSqliteAsync, readDatabaseRecoveryNotice } = await load();
    const database = fakeDatabase();
    harness.open.mockRejectedValueOnce(corrupt()).mockResolvedValueOnce(database);
    vi.spyOn(Date, "now").mockReturnValue(1_786_262_400_000);

    await expect(getSqliteAsync()).resolves.toBe(database);

    expect(harness.open).toHaveBeenCalledTimes(2);
    expect(harness.moves).toEqual([[
      "documents/SQLite/helix.db",
      "documents/SQLite/helix.corrupt-1786262400000.db",
    ]]);
    expect(harness.deletes).toEqual([
      "documents/SQLite/helix.db-wal",
      "documents/SQLite/helix.db-shm",
    ]);
    expect(harness.deleteDatabase).not.toHaveBeenCalled();

    await expect(readDatabaseRecoveryNotice()).resolves.toEqual({
      recoveredAt: 1_786_262_400_000,
      preservedFileName: "helix.corrupt-1786262400000.db",
      platform: "native",
    });
    expect(harness.files.has(MARKER)).toBe(true);

    acknowledgeDatabaseRecoveryNotice();
    await expect(readDatabaseRecoveryNotice()).resolves.toBeNull();
    expect(harness.files.has(MARKER)).toBe(false);
  });

  it("records nothing preserved when there was no file or it could not be moved", async () => {
    harness.files.clear();
    const clean = fakeDatabase();
    harness.open.mockRejectedValueOnce(corrupt()).mockResolvedValueOnce(clean);
    let client = await load();
    await client.getSqliteAsync();
    expect(harness.moves).toEqual([]);
    expect(harness.deletes).toEqual([]);
    expect(harness.deleteDatabase).not.toHaveBeenCalled();
    expect((await client.readDatabaseRecoveryNotice())?.preservedFileName).toBeNull();

    harness.files.add("documents/SQLite/helix.db");
    harness.failMove = true;
    harness.open.mockRejectedValueOnce(corrupt()).mockResolvedValueOnce(fakeDatabase());
    client = await load();
    await client.getSqliteAsync();
    expect(harness.deleteDatabase).toHaveBeenCalledWith("helix.db");
    expect(await client.readDatabaseRecoveryNotice()).toEqual(expect.objectContaining({
      preservedFileName: null,
      platform: "native",
    }));
  });

  it("deletes a corrupt web database and keeps the notice in memory only", async () => {
    harness.platform.OS = "web";
    vi.spyOn(Date, "now").mockReturnValue(1_786_262_400_000);
    harness.open.mockRejectedValueOnce(corrupt()).mockResolvedValueOnce(fakeDatabase());
    const { acknowledgeDatabaseRecoveryNotice, getSqliteAsync, readDatabaseRecoveryNotice } = await load();
    await getSqliteAsync();

    expect(harness.deleteDatabase).toHaveBeenCalledWith("helix.db");
    expect(harness.moves).toEqual([]);
    expect(harness.files.has(MARKER)).toBe(false);
    await expect(readDatabaseRecoveryNotice()).resolves.toEqual({
      recoveredAt: 1_786_262_400_000,
      preservedFileName: null,
      platform: "web",
    });
    harness.files.add(MARKER);
    harness.contents.set(MARKER, JSON.stringify({ recoveredAt: 1, preservedFileName: null, platform: "native" }));
    acknowledgeDatabaseRecoveryNotice();
    await expect(readDatabaseRecoveryNotice()).resolves.toBeNull();
    expect(harness.files.has(MARKER)).toBe(true);
  });

  it("reads a notice a previous launch left, and refuses one it cannot trust", async () => {
    const { acknowledgeDatabaseRecoveryNotice, readDatabaseRecoveryNotice } = await load();
    await expect(readDatabaseRecoveryNotice()).resolves.toBeNull();
    acknowledgeDatabaseRecoveryNotice();
    expect(harness.deletes).toEqual([]);

    const valid = { recoveredAt: 1_786_262_400_000, preservedFileName: null, platform: "web" };
    harness.contents.set(MARKER, JSON.stringify(valid));
    harness.files.add(MARKER);
    await expect(readDatabaseRecoveryNotice()).resolves.toEqual(valid);

    for (const refused of [
      "not json",
      "null",
      "7",
      JSON.stringify({ ...valid, recoveredAt: 1.5 }),
      JSON.stringify({ ...valid, recoveredAt: "1786262400000" }),
      JSON.stringify({ ...valid, preservedFileName: 12 }),
      JSON.stringify({ ...valid, platform: "desktop" }),
    ]) {
      harness.contents.set(MARKER, refused);
      await expect(readDatabaseRecoveryNotice(), refused).resolves.toBeNull();
    }
    harness.contents.set(MARKER, JSON.stringify({ ...valid, preservedFileName: "helix.corrupt-1.db", platform: "native" }));
    await expect(readDatabaseRecoveryNotice()).resolves.toEqual(expect.objectContaining({ platform: "native" }));

    harness.failFiles = true;
    await expect(readDatabaseRecoveryNotice()).resolves.toBeNull();
  });

  it("keeps the in-memory notice when the marker cannot be written or removed", async () => {
    harness.failFiles = true;
    harness.open.mockRejectedValueOnce(corrupt()).mockResolvedValueOnce(fakeDatabase());
    const { acknowledgeDatabaseRecoveryNotice, getSqliteAsync, readDatabaseRecoveryNotice } = await load();
    await getSqliteAsync();
    expect(harness.deleteDatabase).toHaveBeenCalledWith("helix.db");
    await expect(readDatabaseRecoveryNotice()).resolves.toEqual(expect.objectContaining({ platform: "native" }));
    expect(() => acknowledgeDatabaseRecoveryNotice()).not.toThrow();
    harness.failFiles = false;
    await expect(readDatabaseRecoveryNotice()).resolves.toBeNull();
  });
});
