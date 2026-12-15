/**
 * What the database client (`src/kit/db/client.ts`) asks of this app: how a
 * corrupt copy is replaced. A local-only workspace's rows may exist nowhere
 * else, so the native file is moved aside, not deleted (FAMILY "A corrupt
 * database is rebuilt, not moved aside"), and the person is told where it went.
 */

import { deleteDatabaseAsync } from "expo-sqlite";
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import { APP } from "./identity";

const DB_NAME = `${APP}.db`;
const RECOVERY_MARKER_NAME = "helix.database-recovery.json";

export interface DatabaseRecoveryNotice {
  recoveredAt: number;
  preservedFileName: string | null;
  platform: "native" | "web";
}

let volatileRecoveryNotice: DatabaseRecoveryNotice | null = null;

function recoveryMarkerFile(): File {
  return new File(Paths.document, RECOVERY_MARKER_NAME);
}

function validRecoveryNotice(value: unknown): value is DatabaseRecoveryNotice {
  // null throws here, and the caller reads a throw as no notice.
  const notice = value as Partial<DatabaseRecoveryNotice>;
  return Number.isSafeInteger(notice.recoveredAt)
    && (notice.preservedFileName == null || typeof notice.preservedFileName === "string")
    && (notice.platform === "native" || notice.platform === "web");
}

function recordDatabaseRecovery(notice: DatabaseRecoveryNotice): void {
  volatileRecoveryNotice = notice;
  if (Platform.OS === "web") return;
  try {
    recoveryMarkerFile().writeSync(JSON.stringify(notice));
  } catch {
    // The in-memory marker still guarantees a notice in this launch. A marker
    // write must never replace the successfully opened fresh database with a
    // second startup failure.
  }
}

export async function readDatabaseRecoveryNotice(): Promise<DatabaseRecoveryNotice | null> {
  if (volatileRecoveryNotice) return volatileRecoveryNotice;
  if (Platform.OS === "web") return null;
  try {
    const marker = recoveryMarkerFile();
    if (!marker.exists) return null;
    const parsed: unknown = JSON.parse(await marker.text());
    return validRecoveryNotice(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function acknowledgeDatabaseRecoveryNotice(): void {
  volatileRecoveryNotice = null;
  if (Platform.OS === "web") return;
  try {
    const marker = recoveryMarkerFile();
    if (marker.exists) marker.delete();
  } catch {
    // A stale marker may repeat the warning on the next launch, which is safer
    // than hiding a recovery event whose acknowledgement could not be stored.
  }
}

/**
 * On native the file is renamed (`helix.corrupt-<ts>.db`) so the data can
 * still be recovered by hand. Orphan WAL/SHM files are removed so they can't
 * attach to the fresh database. Web's OPFS backend exposes no rename here, so
 * delete remains the only option (sync re-hydrates from the cloud on the next pull).
 */
export async function setAsideCorrupt(): Promise<void> {
  const recoveredAt = Date.now();
  if (Platform.OS === "web") {
    await deleteDatabaseAsync(DB_NAME);
    recordDatabaseRecovery({ recoveredAt, preservedFileName: null, platform: "web" });
    return;
  }
  let preservedFileName: string | null = null;
  try {
    const dir = new Directory(Paths.document, "SQLite");
    const main = new File(dir, DB_NAME);
    if (main.exists) {
      preservedFileName = `helix.corrupt-${recoveredAt}.db`;
      // Awaited: an un-awaited rejection would skip the fallback below and still report the file as preserved.
      await main.move(new File(dir, preservedFileName));
    }
    for (const suffix of ["-wal", "-shm"]) {
      const side = new File(dir, `${DB_NAME}${suffix}`);
      if (side.exists) side.delete();
    }
  } catch {
    preservedFileName = null;
    await deleteDatabaseAsync(DB_NAME); // nothing could be set aside: delete, as the web does
  }
  recordDatabaseRecovery({ recoveredAt, preservedFileName, platform: "native" });
}
