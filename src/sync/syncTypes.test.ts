import { describe, expect, it } from "vitest";

import { LOCAL_SCHEMA_VERSION } from "@/data/migrations";
import {
  accountsFileSchema,
  CorruptDataError,
  SchemaTooNewError,
  syncManifestSchema,
  transactionFileSchema,
} from "@/sync/syncTypes";

describe("sync schemas", () => {
  it("validates a strict manifest", () => {
    expect(
      syncManifestSchema.parse({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        files: {
          "accounts.json": {
            driveFileId: "fake-accounts",
            revision: "1",
            updatedAt: "2026-11-26T12:00:00.000Z",
          },
        },
        devices: {
          "device-a": { lastSyncAt: "2026-11-26T12:00:00.000Z" },
        },
      }),
    ).toHaveProperty("schemaVersion", LOCAL_SCHEMA_VERSION);
  });

  it("rejects unknown manifest fields", () => {
    expect(
      syncManifestSchema.safeParse({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        files: {},
        devices: {},
        unknown: true,
      }).success,
    ).toBe(false);
  });

  it("validates entity and transaction file records", () => {
    expect(
      accountsFileSchema.safeParse({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: [],
      }).success,
    ).toBe(true);
    expect(
      transactionFileSchema.safeParse({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: [],
      }).success,
    ).toBe(true);
  });

  it("provides typed sync errors", () => {
    expect(new CorruptDataError().name).toBe("CorruptDataError");
    expect(new SchemaTooNewError(LOCAL_SCHEMA_VERSION + 1).schemaVersion).toBe(
      LOCAL_SCHEMA_VERSION + 1,
    );
  });
});
