import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";

import { exportBackup } from "@/data/backup";
import { createDatabase, ensureDatabaseReady, type LocaledgerDatabase } from "@/data/db";
import { LOCAL_SCHEMA_VERSION } from "@/data/migrations";
import { toPaise } from "@/domain/money";
import { FakeDrive } from "@/sync/fakeDrive";
import { runSync } from "@/sync/syncEngine";
import {
  AuthError,
  CorruptDataError,
  NetworkError,
  SchemaTooNewError,
  SyncCancelledError,
  type SyncManifest,
} from "@/sync/syncTypes";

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

const account = (overrides: {
  id: string;
  name: string;
  updatedAt: string;
  deviceId?: string;
  deleted?: boolean;
}) => ({
  id: overrides.id,
  createdAt: "2026-11-26T12:00:00.000Z",
  updatedAt: overrides.updatedAt,
  deleted: overrides.deleted ?? false,
  deviceId: overrides.deviceId,
  name: overrides.name,
  type: "cash" as const,
  openingDate: "2026-11-26T00:00:00.000Z",
  startingBalance: toPaise(0),
  currency: "INR" as const,
  note: "",
  hideFromTransactions: false,
  hideFromReports: false,
});

describe("sync engine", () => {
  it("uploads local data and writes a manifest last", async () => {
    const database = await setupDatabase("sync-engine-first");
    await database.accounts.put(
      account({
        id: "10000000-0000-4000-8000-000000000001",
        name: "Wallet",
        updatedAt: "2026-11-26T12:00:00.000Z",
        deviceId: "device-a",
      }),
    );
    const drive = new FakeDrive({
      now: () => new Date("2026-11-26T12:00:00.000Z"),
    });

    const result = await runSync(database, drive, "device-a", {
      now: () => new Date("2026-11-26T12:00:00.000Z"),
    });

    expect(result.status).toBe("synced");
    expect(drive.manifest?.schemaVersion).toBe(LOCAL_SCHEMA_VERSION);
    expect(drive.files.has("accounts.json")).toBe(true);
  });

  it("merges two devices by record id and newest updatedAt", async () => {
    const database = await setupDatabase("sync-engine-merge");
    await database.accounts.put(
      account({
        id: "10000000-0000-4000-8000-000000000001",
        name: "Old local",
        updatedAt: "2026-11-26T11:00:00.000Z",
        deviceId: "device-a",
      }),
    );
    const remoteAccount = account({
      id: "10000000-0000-4000-8000-000000000001",
      name: "Remote newer",
      updatedAt: "2026-11-26T12:00:00.000Z",
      deviceId: "device-b",
    });
    const drive = new FakeDrive();
    await drive.putFile(
      "accounts.json",
      JSON.stringify({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: [remoteAccount],
      }),
    );
    const manifest: SyncManifest = {
      schemaVersion: LOCAL_SCHEMA_VERSION,
      files: {
        "accounts.json": {
          driveFileId: "fake-accounts.json",
          revision: "1",
          updatedAt: "2026-11-26T12:00:00.000Z",
        },
      },
      devices: {},
    };
    await drive.putManifest(manifest);

    await runSync(database, drive, "device-a");
    const stored = await database.accounts.get(remoteAccount.id);
    expect(stored?.name).toBe("Remote newer");
  });

  it("requires confirmation before merging two populated sides", async () => {
    const database = await setupDatabase("sync-engine-confirm");
    await database.accounts.put(
      account({
        id: "10000000-0000-4000-8000-000000000010",
        name: "Local",
        updatedAt: "2026-11-26T11:00:00.000Z",
        deviceId: "device-a",
      }),
    );
    const remoteAccount = account({
      id: "10000000-0000-4000-8000-000000000011",
      name: "Remote",
      updatedAt: "2026-11-26T12:00:00.000Z",
      deviceId: "device-b",
    });
    const drive = new FakeDrive();
    await drive.putFile(
      "accounts.json",
      JSON.stringify({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: [remoteAccount],
      }),
    );
    await drive.putManifest({
      schemaVersion: LOCAL_SCHEMA_VERSION,
      files: {
        "accounts.json": {
          driveFileId: "fake-accounts.json",
          revision: "1",
          updatedAt: "2026-11-26T12:00:00.000Z",
        },
      },
      devices: {},
    });

    await expect(
      runSync(database, drive, "device-a", {
        confirmBothPopulated: () => false,
      }),
    ).rejects.toBeInstanceOf(SyncCancelledError);
  });

  it("propagates a tombstone and never resurrects the old live copy", async () => {
    const database = await setupDatabase("sync-engine-tombstone");
    await database.accounts.put(
      account({
        id: "10000000-0000-4000-8000-000000000002",
        name: "Remote live",
        updatedAt: "2026-11-26T11:00:00.000Z",
      }),
    );
    const tombstone = account({
      id: "10000000-0000-4000-8000-000000000002",
      name: "Remote live",
      updatedAt: "2026-11-26T12:00:00.000Z",
      deleted: true,
    });
    const drive = new FakeDrive();
    await drive.putFile(
      "accounts.json",
      JSON.stringify({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: [tombstone],
      }),
    );
    await drive.putManifest({
      schemaVersion: LOCAL_SCHEMA_VERSION,
      files: {
        "accounts.json": {
          driveFileId: "fake-accounts.json",
          revision: "1",
          updatedAt: "2026-11-26T12:00:00.000Z",
        },
      },
      devices: {},
    });

    await runSync(database, drive, "device-a");
    expect(
      (await database.accounts.get(tombstone.id))?.deleted,
    ).toBe(true);
  });

  it("stops on corrupt or newer-schema remote files", async () => {
    const database = await setupDatabase("sync-engine-corrupt");
    const corruptDrive = new FakeDrive();
    await corruptDrive.putManifest({
      schemaVersion: LOCAL_SCHEMA_VERSION,
      files: {
        "accounts.json": {
          driveFileId: "fake",
          revision: "1",
          updatedAt: "2026-11-26T12:00:00.000Z",
        },
      },
      devices: {},
    });
    await corruptDrive.putFile("accounts.json", "{ invalid");
    await expect(
      runSync(database, corruptDrive, "device-a"),
    ).rejects.toBeInstanceOf(CorruptDataError);

    const newerDrive = new FakeDrive();
    await newerDrive.putFile(
      "accounts.json",
      JSON.stringify({
        schemaVersion: LOCAL_SCHEMA_VERSION + 1,
        records: [],
      }),
    );
    await newerDrive.putManifest({
      schemaVersion: LOCAL_SCHEMA_VERSION,
      files: {
        "accounts.json": {
          driveFileId: "fake",
          revision: "1",
          updatedAt: "2026-11-26T12:00:00.000Z",
        },
      },
      devices: {},
    });
    await expect(
      runSync(database, newerDrive, "device-a"),
    ).rejects.toBeInstanceOf(SchemaTooNewError);
  });

  it("leaves the manifest unchanged after partial upload", async () => {
    const database = await setupDatabase("sync-engine-partial");
    const drive = new FakeDrive({ failNextUpload: true });
    await expect(
      runSync(database, drive, "device-a"),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(drive.manifest).toBeUndefined();
  });

  it("stays local and surfaces offline and auth failures", async () => {
    const database = await setupDatabase("sync-engine-failures");
    const offline = new FakeDrive({ offline: true });
    await expect(
      runSync(database, offline, "device-a"),
    ).rejects.toBeInstanceOf(NetworkError);

    const expired = new FakeDrive({ tokenExpired: true });
    await expect(
      runSync(database, expired, "device-a"),
    ).rejects.toBeInstanceOf(AuthError);

    expect(await exportBackup(database)).toBeTypeOf("string");
  });
});
