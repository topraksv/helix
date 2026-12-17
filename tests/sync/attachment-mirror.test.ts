/**
 * The rules that decide whether a document survives.
 *
 * Two of these are the reason this file exists rather than the reason it is
 * thorough. A path assembled from a row instead of the session would let a
 * synced row address another account's folder, and the storage policy compares
 * exactly that first segment. And a reconcile that removed "any object no live
 * row names" would delete a receipt another device added ten seconds ago and
 * this one has not pulled yet — a data loss with no error and no undo.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_ATTACHMENT_BYTES } from "../../src/domain/attachments";

const rows = vi.fn(async (): Promise<unknown[]> => []);
const bytesFor = vi.fn(async (_name: string): Promise<Uint8Array | null> => null);
const written = vi.fn(async (_name: string, _bytes: Uint8Array) => {});
const pruned = vi.fn(async (_live: ReadonlySet<string>) => 0);
const warned = vi.fn();
const held = vi.fn(async (_names: readonly string[]) => new Set<string>());

/** `sync_state`, which outlives the module the way the database outlives a launch. */
const state = new Map<string, string>();
vi.mock("../../src/kit/db/client", () => ({
  getSqliteAsync: async () => ({
    getAllAsync: (_sql: string, _params: unknown[]) => rows(),
    getFirstAsync: async (_sql: string, [key]: [string]) => (state.has(key) ? { last_pulled_at: state.get(key) } : null),
    runAsync: async (_sql: string, [key, value]: [string, string]) => void state.set(key, value),
  }),
}));
vi.mock("../../src/services/attachment-store", () => ({
  readAttachmentBytes: (name: string) => bytesFor(name),
  writeAttachmentBytes: (name: string, bytes: Uint8Array) => written(name, bytes),
  pruneOrphanAttachmentFiles: (live: ReadonlySet<string>) => pruned(live),
  presentAttachments: (names: readonly string[]) => held(names),
}));
vi.mock("../../src/services/logger", () => ({ devWarning: (...args: unknown[]) => warned(...args), devError: vi.fn() }));

const storage = {
  list: vi.fn(async (_prefix: string, _options?: { limit: number; offset: number }) =>
    ({ data: [] as { name: string }[], error: null as { message: string } | null })),
  upload: vi.fn(async (_path: string, _body: Uint8Array, _options?: unknown) =>
    ({ error: null as { message: string } | null })),
  remove: vi.fn(async (_paths: string[]) => ({ error: null as { message: string } | null })),
  download: vi.fn(async (_path: string) =>
    ({ data: null as Blob | null, error: null as { message: string } | null })),
};
const client = { storage: { from: vi.fn(() => storage) } };
let configured = true;
/** How many times the client is handed out before it is gone, as when the project is unconfigured between two asks. */
let handedOut = Infinity;
vi.mock("../../src/kit/sync/supabase", () => ({ getSupabase: () => (configured && handedOut-- > 0 ? client : null) }));

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NAME = "0198aaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.pdf";
const live = (stored_name: string) => ({ stored_name, mime_type: "application/pdf", deleted_at: null });
const dead = (stored_name: string) => ({ stored_name, mime_type: "application/pdf", deleted_at: "2026-09-02T00:00:00.000Z" });

/** A fresh module each time: reconcile holds an in-flight flag by design. */
async function mirror() {
  vi.resetModules();
  return import("../../src/sync/attachment-mirror");
}

beforeEach(() => {
  configured = true;
  handedOut = Infinity;
  warned.mockClear();
  state.clear();
  rows.mockResolvedValue([]);
  bytesFor.mockResolvedValue(null);
  held.mockClear().mockResolvedValue(new Set());
  written.mockClear();
  storage.list.mockClear().mockResolvedValue({ data: [], error: null });
  storage.upload.mockClear().mockResolvedValue({ error: null });
  storage.remove.mockClear().mockResolvedValue({ error: null });
  storage.download.mockClear().mockResolvedValue({ data: null, error: null });
});

describe("what the mirror sends", () => {
  it("addresses the caller's own folder, and puts the file inside it", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(new Uint8Array([1, 2, 3]));

    await reconcileAttachments(USER);

    expect(storage.upload).toHaveBeenCalledTimes(1);
    expect(storage.upload.mock.calls[0]![0]).toBe(`${USER}/${NAME}`);
    expect(storage.upload.mock.calls[0]![0]).not.toContain(OTHER);
    // The bucket the storage policy guards; upsert, because a retry after a lost
    // answer finds its own object already there.
    expect(client.storage.from).toHaveBeenCalledWith("attachments");
    expect(storage.upload.mock.calls[0]![2]).toEqual({ contentType: "application/pdf", upsert: true });
  });

  it("sends nothing for a row whose bytes this device never held", async () => {
    const { reconcileAttachments } = await mirror();
    // The ordinary case for a row that arrived by sync: there is no file here.
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(null);

    await reconcileAttachments(USER);
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("sends nothing for a file the bucket already has", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(new Uint8Array([1]));
    storage.list.mockResolvedValue({ data: [{ name: NAME }], error: null });

    await reconcileAttachments(USER);
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("refuses a stored name that could not have come from this app", async () => {
    const { reconcileAttachments } = await mirror();
    // A tombstoned row with such a name, which the bucket lists, is not removed either.
    rows.mockResolvedValue([live("../../etc/passwd"), dead("../../etc/shadow")]);
    bytesFor.mockResolvedValue(new Uint8Array([1]));
    storage.list.mockResolvedValue({ data: [{ name: "../../etc/shadow" }], error: null });

    await reconcileAttachments(USER);
    expect(storage.upload).not.toHaveBeenCalled();
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it("refuses a file over the size bound, and one the session ended before it was sent", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(new Uint8Array(MAX_ATTACHMENT_BYTES + 1));
    await reconcileAttachments(USER);
    expect(storage.upload).not.toHaveBeenCalled();
    expect(warned).toHaveBeenCalledWith("attachment.mirror", "refusing to upload a file over the size bound");

    const cut = new AbortController();
    bytesFor.mockImplementation(async () => {
      cut.abort();
      return new Uint8Array([1]);
    });
    const second = await mirror();
    await second.reconcileAttachments(USER, cut.signal);
    expect(storage.upload, "read, then ended, so never sent").not.toHaveBeenCalled();
  });

  it("refuses a user id that is not a session id", async () => {
    const { purgeRemoteAttachments, reconcileAttachments } = await mirror();
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(new Uint8Array([1]));

    await reconcileAttachments("local-only");
    expect(storage.list).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
    await expect(purgeRemoteAttachments("local-only"), "nothing of an account that is not one to clear").resolves.toBe(true);
    expect(storage.list).not.toHaveBeenCalled();
  });

  it("refuses a type the bucket would not accept", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([{ stored_name: NAME, mime_type: "application/zip", deleted_at: null }]);
    bytesFor.mockResolvedValue(new Uint8Array([1]));

    await reconcileAttachments(USER);
    expect(storage.upload).not.toHaveBeenCalled();
  });
});

describe("what the mirror removes", () => {
  it("removes the object behind a delete this device has seen", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([dead(NAME)]);
    storage.list.mockResolvedValue({ data: [{ name: NAME }], error: null });

    await reconcileAttachments(USER);
    expect(storage.remove).toHaveBeenCalledWith([`${USER}/${NAME}`]);
  });

  it("leaves an object no local row mentions, because it may be newer than this device", async () => {
    const { reconcileAttachments } = await mirror();
    const addedElsewhere = "0198ffff-cccc-4ddd-8eee-ffffffffffff.pdf";
    // The device knows about one document and the bucket holds two. The second
    // belongs to a row this device has not pulled yet. Treating it as an orphan
    // is the failure this asymmetry exists to prevent.
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(new Uint8Array([1]));
    storage.list.mockResolvedValue({ data: [{ name: NAME }, { name: addedElsewhere }], error: null });

    await reconcileAttachments(USER);
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it("does nothing at all when the listing failed", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([dead(NAME)]);
    storage.list.mockResolvedValue({ data: null as never, error: { message: "offline" } });

    await reconcileAttachments(USER);
    expect(storage.remove).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();

    storage.list.mockClear();
    await reconcileAttachments(USER, AbortSignal.abort());
    expect(storage.list, "a session that ended is not asked about").not.toHaveBeenCalled();
  });

  it("keeps asking about a removal the bucket refused", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([dead(NAME)]);
    storage.list.mockResolvedValue({ data: [{ name: NAME }], error: null });
    storage.remove.mockResolvedValue({ error: { message: "denied" } });

    await reconcileAttachments(USER);
    expect(warned).toHaveBeenCalledWith("attachment.mirror", "remove denied");
    await reconcileAttachments(USER);
    expect(storage.list, "the object is still up there, so the bucket is asked again").toHaveBeenCalledTimes(2);
  });

  it("walks the listing a page at a time, passing an entry with no name", async () => {
    const { purgeRemoteAttachments } = await mirror();
    const named = Array.from({ length: 99 }, (_, at) => `0198aaaa-bbbb-4ccc-8ddd-${String(at).padStart(12, "0")}.pdf`);
    storage.list
      .mockResolvedValueOnce({ data: [...named.map((name) => ({ name })), {} as { name: string }], error: null })
      .mockResolvedValueOnce({ data: null as never, error: null });

    await expect(purgeRemoteAttachments(USER)).resolves.toBe(true);
    expect(storage.list.mock.calls.map(([, options]) => options)).toEqual([{ limit: 100, offset: 0 }, { limit: 100, offset: 100 }]);
    expect(storage.remove).toHaveBeenCalledWith(named.map((name) => `${USER}/${name}`));
  });

  it("purges every object under the account before it is deleted", async () => {
    const { purgeRemoteAttachments } = await mirror();
    const second = "0198ffff-cccc-4ddd-8eee-ffffffffffff.pdf";
    storage.list.mockResolvedValue({ data: [{ name: NAME }, { name: second }], error: null });

    await expect(purgeRemoteAttachments(USER)).resolves.toBe(true);
    expect(storage.remove).toHaveBeenCalledWith([`${USER}/${NAME}`, `${USER}/${second}`]);
  });

  /** Nothing on the server repeats the purge, so a failure has to be reported rather than swallowed. */
  it("reports a purge it could not finish", async () => {
    const { purgeRemoteAttachments } = await mirror();
    storage.list.mockResolvedValue({ data: null as never, error: { message: "offline" } });
    await expect(purgeRemoteAttachments(USER)).resolves.toBe(false);

    storage.list.mockResolvedValue({ data: [{ name: NAME }], error: null });
    storage.remove.mockResolvedValue({ error: { message: "denied" } });
    await expect(purgeRemoteAttachments(USER)).resolves.toBe(false);

    // The project gone between the purge's ask and the listing's: nothing is known to be clear.
    storage.list.mockClear();
    handedOut = 1;
    await expect(purgeRemoteAttachments(USER)).resolves.toBe(false);
    expect(storage.list).not.toHaveBeenCalled();
  });

  it("reports an empty folder as clear, without a removal", async () => {
    const { purgeRemoteAttachments } = await mirror();
    await expect(purgeRemoteAttachments(USER)).resolves.toBe(true);
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it("erases every document on this device when a session ends, keeping none as live", async () => {
    const { eraseDeviceAttachments } = await mirror();
    pruned.mockClear().mockResolvedValue(2);

    await expect(eraseDeviceAttachments()).resolves.toBe(2);
    expect(pruned).toHaveBeenCalledTimes(1);
    expect([...pruned.mock.calls[0]![0]]).toEqual([]);
  });
});

describe("what the mirror fetches", () => {
  it("writes a downloaded document under the name that was asked for", async () => {
    const { fetchAttachment } = await mirror();
    storage.download.mockResolvedValue({ data: new Blob([new Uint8Array([7, 8])]), error: null });

    expect(await fetchAttachment(USER, NAME)).toBe(true);
    expect(storage.download).toHaveBeenCalledWith(`${USER}/${NAME}`);
    expect(written).toHaveBeenCalledTimes(1);
    expect(written.mock.calls[0]![0]).toBe(NAME);
  });

  it("answers false rather than throwing when the bucket does not have it", async () => {
    const { fetchAttachment } = await mirror();
    storage.download.mockResolvedValue({ data: null, error: { message: "not found" } });

    expect(await fetchAttachment(USER, NAME)).toBe(false);
    expect(written).not.toHaveBeenCalled();

    storage.download.mockRejectedValue(new Error("network down"));
    expect(await fetchAttachment(USER, NAME), "a throw is the same answer").toBe(false);
    expect(warned).toHaveBeenCalledWith("attachment.mirror", "download Error: network down");
  });

  it("refuses to write a document larger than the bound", async () => {
    const { fetchAttachment } = await mirror();
    const tooBig = { arrayBuffer: async () => new ArrayBuffer(25 * 1024 * 1024 + 1) } as Blob;
    storage.download.mockResolvedValue({ data: tooBig, error: null });

    expect(await fetchAttachment(USER, NAME)).toBe(false);
    expect(written).not.toHaveBeenCalled();
  });

  it("does nothing without a configured project", async () => {
    const { fetchAttachment, purgeRemoteAttachments, reconcileAttachments } = await mirror();
    configured = false;
    rows.mockResolvedValue([live(NAME)]);

    expect(await fetchAttachment(USER, NAME)).toBe(false);
    await reconcileAttachments(USER);
    expect(await purgeRemoteAttachments(USER), "no bucket, so nothing of the account's is up there").toBe(true);
    expect(storage.list).not.toHaveBeenCalled();
  });
});

/**
 * The listing this session can skip, and the one it must not.
 *
 * Reconcile runs after every completed sync, so an unconditional listing hands
 * a network request back to a feature whose steady state is "nothing to do".
 * The cache that removes it is also the thing that could silently stop the
 * mirror forever, so both directions are pinned here.
 */
describe("when the mirror asks the bucket again", () => {
  it("stops listing once everything it knows about is settled", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(new Uint8Array([1]));

    await reconcileAttachments(USER);
    expect(storage.list).toHaveBeenCalledTimes(1);
    expect(storage.upload).toHaveBeenCalledTimes(1);

    await reconcileAttachments(USER);
    await reconcileAttachments(USER);
    expect(storage.list).toHaveBeenCalledTimes(1);
    expect(storage.upload).toHaveBeenCalledTimes(1);
  });

  it("does not list for an account with no document at all", async () => {
    const { reconcileAttachments } = await mirror();

    await reconcileAttachments(USER);
    expect(storage.list).not.toHaveBeenCalled();
  });

  it("lists again as soon as a document it has not sent appears", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(new Uint8Array([1]));
    await reconcileAttachments(USER);
    expect(storage.list).toHaveBeenCalledTimes(1);

    const added = "0198cccc-dddd-4eee-8fff-aaaaaaaaaaaa.pdf";
    rows.mockResolvedValue([live(NAME), live(added)]);
    await reconcileAttachments(USER);

    expect(storage.list).toHaveBeenCalledTimes(2);
    expect(storage.upload).toHaveBeenLastCalledWith(`${USER}/${added}`, expect.anything(), expect.anything());
  });

  it("lists again when a document it sent is later deleted", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(new Uint8Array([1]));
    await reconcileAttachments(USER);

    // The tombstone arrives, and the object is still up there.
    rows.mockResolvedValue([dead(NAME)]);
    storage.list.mockResolvedValue({ data: [{ name: NAME }], error: null });
    await reconcileAttachments(USER);

    expect(storage.list).toHaveBeenCalledTimes(2);
    expect(storage.remove).toHaveBeenCalledWith([`${USER}/${NAME}`]);
  });

  it("does not carry one account's listing into the next one's answers", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(new Uint8Array([1]));
    await reconcileAttachments(USER);
    expect(storage.list).toHaveBeenCalledTimes(1);

    // Signing out and in as somebody else. The cache above describes the first
    // account's bucket and must not be allowed to answer for the second's.
    await reconcileAttachments(OTHER);
    expect(storage.list).toHaveBeenCalledTimes(2);
    expect(storage.list.mock.calls[1]![0]).toBe(OTHER);
  });

  it("does not treat a failed first listing as knowledge", async () => {
    const { reconcileAttachments } = await mirror();
    rows.mockResolvedValue([live(NAME)]);
    bytesFor.mockResolvedValue(new Uint8Array([1]));
    storage.list.mockResolvedValue({ data: null as never, error: { message: "offline" } });

    await reconcileAttachments(USER);
    expect(storage.upload).not.toHaveBeenCalled();

    // Back online: the document must still be sent, not skipped as settled.
    storage.list.mockResolvedValue({ data: [], error: null });
    await reconcileAttachments(USER);
    expect(storage.upload).toHaveBeenCalledTimes(1);
  });
});

/**
 * What a sign-out would erase with no copy anywhere.
 *
 * A document's bytes travel apart from its row, so an empty outbox says
 * nothing about them. The count has to be honest in both directions: a file
 * the bucket already holds is not at risk, and a file this session never got
 * to ask about is not known to be safe.
 */
describe("what a sign-out would lose", () => {
  const SENT = "0198ffff-cccc-4ddd-8eee-ffffffffffff.pdf";

  it("counts only what is held here and not seen in the bucket", async () => {
    const { reconcileAttachments, unsentAttachments } = await mirror();
    const unheld = "0198eeee-cccc-4ddd-8eee-ffffffffffff.pdf";
    const alsoSent = "0198cccc-cccc-4ddd-8eee-ffffffffffff.pdf";
    rows.mockResolvedValue([live(NAME), live(SENT), live(alsoSent), live(unheld), dead("0198dddd-cccc-4ddd-8eee-ffffffffffff.pdf")]);
    held.mockResolvedValue(new Set([NAME, SENT, alsoSent]));
    // The bucket has two of them; NAME fails to upload, so it stays at risk.
    storage.list.mockResolvedValue({ data: [{ name: SENT }, { name: alsoSent }], error: null });
    storage.upload.mockResolvedValue({ error: { message: "offline" } });
    bytesFor.mockResolvedValue(new Uint8Array([1]));
    await reconcileAttachments(USER);

    await expect(unsentAttachments(USER)).resolves.toEqual({ count: 1, verified: true });
    expect(held).toHaveBeenCalledWith([NAME, SENT, alsoSent, unheld]);
  });

  it("counts every held document, unverified, before any listing has answered", async () => {
    const { unsentAttachments } = await mirror();
    rows.mockResolvedValue([live(NAME), live(SENT)]);
    held.mockResolvedValue(new Set([NAME, SENT]));

    await expect(unsentAttachments(USER)).resolves.toEqual({ count: 2, verified: false });
  });

  it("answers, unverified, from the account's last listing once no listing of this launch can", async () => {
    const first = await mirror();
    rows.mockResolvedValue([live(NAME), live(SENT)]);
    held.mockResolvedValue(new Set([NAME, SENT]));
    storage.list.mockResolvedValue({ data: [{ name: SENT }], error: null });
    storage.upload.mockResolvedValue({ error: { message: "offline" } });
    bytesFor.mockResolvedValue(new Uint8Array([1]));
    await first.reconcileAttachments(USER);

    // A relaunch, or another account signed in: the sent one is not called lost.
    const { unsentAttachments } = await mirror();
    await expect(unsentAttachments(USER)).resolves.toEqual({ count: 1, verified: false });
  });

  it("forgets what was sent once the account's folder is purged", async () => {
    const first = await mirror();
    rows.mockResolvedValue([live(SENT)]);
    held.mockResolvedValue(new Set([SENT]));
    storage.list.mockResolvedValue({ data: [{ name: SENT }], error: null });
    await first.reconcileAttachments(USER);
    await first.purgeRemoteAttachments(USER);

    const { unsentAttachments } = await mirror();
    await expect(unsentAttachments(USER)).resolves.toEqual({ count: 1, verified: false });
  });

  it("does not keep a removed document as sent when the pass is cut short", async () => {
    const first = await mirror();
    rows.mockResolvedValue([live(SENT)]);
    storage.list.mockResolvedValue({ data: [{ name: SENT }], error: null });
    await first.reconcileAttachments(USER);

    const second = await mirror();
    const cut = new AbortController();
    rows.mockResolvedValue([dead(SENT), live(NAME)]);
    storage.remove.mockImplementation(async () => {
      cut.abort();
      return { error: null };
    });
    await second.reconcileAttachments(USER, cut.signal);

    // The delete is undone; the bucket no longer holds it.
    rows.mockResolvedValue([live(SENT)]);
    held.mockResolvedValue(new Set([SENT]));
    const { unsentAttachments } = await mirror();
    await expect(unsentAttachments(USER)).resolves.toEqual({ count: 1, verified: false });
  });

  it("forgets what was sent when the purge finds the folder already empty", async () => {
    state.set(`attachments-sent:${USER}`, JSON.stringify([SENT]));
    const { purgeRemoteAttachments, unsentAttachments } = await mirror();
    rows.mockResolvedValue([live(SENT)]);
    held.mockResolvedValue(new Set([SENT]));
    await expect(purgeRemoteAttachments(USER)).resolves.toBe(true);

    await expect(unsentAttachments(USER)).resolves.toEqual({ count: 1, verified: false });
  });

  it("does not answer for one account with another's listing", async () => {
    const { reconcileAttachments, unsentAttachments } = await mirror();
    rows.mockResolvedValue([live(SENT)]);
    held.mockResolvedValue(new Set([SENT]));
    storage.list.mockResolvedValue({ data: [{ name: SENT }], error: null });
    await reconcileAttachments(OTHER);

    await expect(unsentAttachments(USER)).resolves.toEqual({ count: 1, verified: false });
  });

  it("has nothing to count without a live document", async () => {
    const { unsentAttachments } = await mirror();
    rows.mockResolvedValue([dead(NAME)]);

    await expect(unsentAttachments(USER)).resolves.toEqual({ count: 0, verified: true });
    expect(held).not.toHaveBeenCalled();
  });
});
