import type { LocaledgerDatabase, BackupSnapshot } from "@/data/db";
import { snapshotExistingDatabase, type BackupOptions } from "@/data/backup";
import { snapshotFileSchema, type SnapshotFile } from "@/sync/syncTypes";

export interface SnapshotDrive {
  getFile(name: string): Promise<{ content: string } | undefined>;
  putFile(name: string, content: string): Promise<unknown>;
}

export async function createLocalSnapshot(
  database: LocaledgerDatabase,
  options: BackupOptions = {},
): Promise<BackupSnapshot> {
  return snapshotExistingDatabase(database, options);
}

export async function createRemoteSnapshot(
  drive: SnapshotDrive,
  snapshot: SnapshotFile,
  name?: string,
): Promise<string> {
  const snapshotName =
    name ??
    `backups/${snapshot.snapshot.exportedAt.replaceAll(":", "-")}.json`;
  await drive.putFile(
    snapshotName,
    JSON.stringify(snapshotFileSchema.parse(snapshot)),
  );
  return snapshotName;
}

export async function getLatestRemoteSnapshot(
  drive: SnapshotDrive,
  names: readonly string[],
): Promise<SnapshotFile | undefined> {
  const sorted = [...names].sort().reverse();
  for (const name of sorted) {
    const file = await drive.getFile(name);
    if (!file) {
      continue;
    }
    try {
      const parsed = JSON.parse(file.content) as unknown;
      const snapshot = snapshotFileSchema.parse(parsed);
      return snapshot;
    } catch {
      // Continue to the next valid snapshot instead of replacing live data.
    }
  }
  return undefined;
}
