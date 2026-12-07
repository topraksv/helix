// An uncaught failure must reach the ring, the previous handler must still run, and installing twice must not chain.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recordDiagnostic = vi.fn();
vi.mock("../../src/services/diagnostics", () => ({ recordDiagnostic }));

/** A fresh module, because the install is once per process by design. */
async function freshLogger() {
  vi.resetModules();
  return import("../../src/services/logger");
}

type Listener = (event: unknown) => void;

function fakeHost() {
  const listeners = new Map<string, Listener[]>();
  const nativeCrashReport = vi.fn();
  let globalHandler: ((error: unknown, isFatal?: boolean) => void) | undefined = nativeCrashReport;
  return {
    nativeCrashReport,
    emit: (type: string, event: unknown) => listeners.get(type)?.forEach((listener) => listener(event)),
    crash: (error: unknown, isFatal?: boolean) => globalHandler?.(error, isFatal),
    listenerCount: (type: string) => listeners.get(type)?.length ?? 0,
    host: {
      ErrorUtils: {
        getGlobalHandler: () => globalHandler,
        setGlobalHandler: (handler: (error: unknown, isFatal?: boolean) => void) => {
          globalHandler = handler;
        },
      },
      addEventListener: (type: string, listener: Listener) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
    },
  };
}

async function installed() {
  const { installCrashHandlers } = await freshLogger();
  const world = fakeHost();
  installCrashHandlers(world.host);
  return { world, installCrashHandlers };
}

beforeEach(() => recordDiagnostic.mockClear());

describe("installCrashHandlers", () => {
  it("records an uncaught native error and still lets the app crash loudly", async () => {
    const { world } = await installed();

    const error = new Error("boom");
    world.crash(error, true);

    expect(recordDiagnostic).toHaveBeenCalledWith("crash.fatal", "error", error);
    // The red box in development and the native crash report in production
    // both hang off the handler that was already there.
    expect(world.nativeCrashReport).toHaveBeenCalledWith(error, true);
  });

  it("separates a fatal crash from one the runtime survived", async () => {
    const { world } = await installed();

    world.crash(new Error("recoverable"), false);
    expect(recordDiagnostic).toHaveBeenCalledWith("crash.uncaught", "error", expect.any(Error));
  });

  it("records a rejected promise that nothing caught", async () => {
    const { world } = await installed();

    const reason = new Error("no catch");
    world.emit("unhandledrejection", { reason });
    expect(recordDiagnostic).toHaveBeenCalledWith("crash.rejection", "error", reason);
  });

  it("falls back to the message when a web error event carries no error object", async () => {
    const { world } = await installed();

    world.emit("error", { message: "Script error." });
    expect(recordDiagnostic).toHaveBeenCalledWith("crash.uncaught", "error", "Script error.");
  });

  it("installs once, so a Fast Refresh cannot chain the handler onto itself", async () => {
    const { world, installCrashHandlers } = await installed();
    installCrashHandlers(world.host);
    installCrashHandlers(world.host);

    world.crash(new Error("once"), true);
    expect(recordDiagnostic).toHaveBeenCalledTimes(1);
    expect(world.listenerCount("error")).toBe(1);
    expect(world.listenerCount("unhandledrejection")).toBe(1);
  });

  it("still delegates when the recorder itself throws", async () => {
    const { world } = await installed();
    recordDiagnostic.mockImplementationOnce(() => {
      throw new Error("storage is gone");
    });

    const error = new Error("boom");
    expect(() => world.crash(error, true)).not.toThrow();
    expect(world.nativeCrashReport).toHaveBeenCalledWith(error, true);
  });

  it("works on a host with neither ErrorUtils nor addEventListener", async () => {
    const { installCrashHandlers } = await freshLogger();
    expect(() => installCrashHandlers({})).not.toThrow();
  });

  it("records a crash with no handler before it, and a web event that arrives as null", async () => {
    const { installCrashHandlers } = await freshLogger();
    let handler: ((error: unknown, isFatal?: boolean) => void) | undefined;
    const world = fakeHost();
    installCrashHandlers({ ...world.host, ErrorUtils: { getGlobalHandler: () => undefined, setGlobalHandler: (next) => { handler = next; } } });

    handler!("first", true);
    world.emit("error", null);
    world.emit("unhandledrejection", null);
    expect(recordDiagnostic.mock.calls).toEqual([
      ["crash.fatal", "error", "first"],
      ["crash.uncaught", "error", null],
      ["crash.rejection", "error", null],
    ]);
  });
});

// Production keeps raw errors off the console; only a development build prints them.
describe.each([undefined, false, true])("devError and devWarning with __DEV__ %s", (flag) => {
  const dev = globalThis as { __DEV__?: boolean };
  afterEach(() => {
    delete dev.__DEV__;
    vi.restoreAllMocks();
  });

  it("record the incident and print it only in development", async () => {
    if (flag !== undefined) dev.__DEV__ = flag;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { devError, devWarning } = await freshLogger();
    devError("a", "raw", { row: 1 });
    devError("b", "raw");
    devWarning("c", "slow");
    expect(recordDiagnostic.mock.calls).toEqual([["a", "error", "raw"], ["b", "error", "raw"], ["c", "warning", "slow"]]);
    const printed = (scope: string, detail: unknown) => ["Helix development error", { scope, error: "raw", detail }];
    expect(error.mock.calls).toEqual(flag ? [printed("a", { row: 1 }), printed("b", "")] : []);
    expect(warn.mock.calls).toEqual(flag ? [["Helix development warning", { scope: "c", message: "slow" }]] : []);
  });
});
