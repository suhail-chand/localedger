import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";

import { exportBackup, parseBackupJson } from "@/data/backup";
import { createDatabase, ensureDatabaseReady, type LocaledgerDatabase } from "@/data/db";
import { LOCAL_SCHEMA_VERSION } from "@/data/migrations";
import { FakeDrive } from "@/sync/fakeDrive";
import {
  createLocalSnapshot,
  createRemoteSnapshot,
  getLatestRemoteSnapshot,
} from "@/sync/snapshots";

const databases: LocaledgerDatabase[] = [];

async function setupDatabase(name: string): Promise<LocaledgerDatabase> {
  const database = createDatabase(name);
  databases.push(database);
  await ensureDatabaseReady(database);
  return database;
}

afterEach(async () => {
  await Promise.all(
    databases.splice(0).map(async (database) => {
      database.close();
      await database.delete();
    }),
  );
});

describe("sync snapshots", () => {
  it("creates a recoverable local snapshot", async () => {
    const database = await setupDatabase("sync-snapshot-local");
    const snapshot = await createLocalSnapshot(database, {
      now: () => new Date("2026-11-26T12:00:00.000Z"),
      idFactory: () => "40000000-0000-4000-8000-000000000099",
    });
    expect(snapshot.document.schemaVersion).toBe(LOCAL_SCHEMA_VERSION);
  });

  it("writes and recovers a valid remote snapshot", async () => {
    const database = await setupDatabase("sync-snapshot-remote");
    const json = await exportBackup(
      database,
      new Date("2026-11-26T12:00:00.000Z"),
    );
    const snapshot = parseBackupJson(json);
    const drive = new FakeDrive({
      now: () => new Date("2026-11-26T12:00:00.000Z"),
    });
    await createRemoteSnapshot(drive, {
      schemaVersion: LOCAL_SCHEMA_VERSION,
      snapshot,
    });

    const recovered = await getLatestRemoteSnapshot(drive, [
      "backups/2026-11-26T12-00-00.000Z.json",
    ]);
    expect(recovered?.schemaVersion).toBe(LOCAL_SCHEMA_VERSION);
  });

  it("skips corrupt remote snapshots", async () => {
    const drive = new FakeDrive();
    await drive.putFile("backups/corrupt.json", "{ invalid");
    await expect(
      getLatestRemoteSnapshot(drive, ["backups/corrupt.json"]),
    ).resolves.toBeUndefined();
  });
});
