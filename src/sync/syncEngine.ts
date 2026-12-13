import {
  exportBackup,
  parseBackupJson,
  restoreBackup,
  type BackupDocument,
} from "@/data/backup";
import type { LocaledgerDatabase } from "@/data/db";
import { LOCAL_SCHEMA_VERSION } from "@/data/migrations";
import { mergeRecords } from "@/domain/merge";
import { toUtcIso } from "@/domain/ids";
import {
  accountsFileSchema,
  categoriesFileSchema,
  ConflictError,
  CorruptDataError,
  labelsFileSchema,
  payeesFileSchema,
  schedulesFileSchema,
  SchemaTooNewError,
  settingsFileSchema,
  syncManifestSchema,
  transactionFileSchema,
  SyncCancelledError,
  type SyncManifest,
} from "@/sync/syncTypes";
import { createLocalSnapshot, createRemoteSnapshot } from "@/sync/snapshots";

export interface SyncDrive {
  getManifest(): Promise<SyncManifest | undefined>;
  getFile(name: string): Promise<{ content: string } | undefined>;
  putFile(name: string, content: string): Promise<{
    revision: string;
    updatedAt: string;
  }>;
  putManifest(manifest: SyncManifest): Promise<void>;
}

export interface SyncOptions {
  now?: () => Date;
  maxRetries?: number;
  snapshotsToKeep?: number;
  confirmBothPopulated?: (summary: FirstSyncSummary) => boolean | Promise<boolean>;
}

export interface SyncResult {
  status: "synced";
  merged: BackupDocument;
  uploadedFiles: number;
}

export interface FirstSyncSummary {
  classification: "remote_empty" | "local_empty" | "both_populated";
  localRecordCount: number;
  remoteRecordCount: number;
}

function countBackupRecords(backup: BackupDocument): number {
  return (
    backup.data.accounts.length +
    backup.data.categoryGroups.length +
    backup.data.categories.length +
    backup.data.payeeGroups.length +
    backup.data.payees.length +
    backup.data.labels.length +
    backup.data.transactions.length +
    backup.data.scheduledTransactions.length +
    backup.data.occurrenceRecords.length +
    backup.data.settings.length
  );
}

export function classifyFirstSync(
  local: BackupDocument,
  remote?: BackupDocument,
): FirstSyncSummary {
  const localRecordCount = countBackupRecords(local);
  const remoteRecordCount = remote ? countBackupRecords(remote) : 0;
  if (localRecordCount > 0 && remoteRecordCount > 0) {
    return {
      classification: "both_populated",
      localRecordCount,
      remoteRecordCount,
    };
  }
  if (remoteRecordCount > 0) {
    return {
      classification: "local_empty",
      localRecordCount,
      remoteRecordCount,
    };
  }
  return {
    classification: "remote_empty",
    localRecordCount,
    remoteRecordCount,
  };
}

function emptyBackup(exportedAt: string): BackupDocument {
  return {
    schemaVersion: LOCAL_SCHEMA_VERSION,
    exportedAt,
    data: {
      accounts: [],
      categoryGroups: [],
      categories: [],
      payeeGroups: [],
      payees: [],
      labels: [],
      transactions: [],
      scheduledTransactions: [],
      occurrenceRecords: [],
      settings: [],
    },
  };
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new CorruptDataError("A Drive JSON file is invalid");
  }
}

function assertSchemaVersion(parsed: unknown): number {
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("schemaVersion" in parsed)
  ) {
    throw new CorruptDataError("A Drive file has no schemaVersion");
  }
  const version = (parsed as { schemaVersion?: unknown }).schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version)) {
    throw new CorruptDataError("A Drive file has an invalid schemaVersion");
  }
  if (version > LOCAL_SCHEMA_VERSION) {
    throw new SchemaTooNewError(version);
  }
  return version;
}

function mergeBackupDocuments(
  local: BackupDocument,
  remote: BackupDocument,
): BackupDocument {
  return {
    ...local,
    exportedAt:
      local.exportedAt >= remote.exportedAt
        ? local.exportedAt
        : remote.exportedAt,
    data: {
      accounts: mergeRecords(local.data.accounts, remote.data.accounts),
      categoryGroups: mergeRecords(
        local.data.categoryGroups,
        remote.data.categoryGroups,
      ),
      categories: mergeRecords(local.data.categories, remote.data.categories),
      payeeGroups: mergeRecords(
        local.data.payeeGroups,
        remote.data.payeeGroups,
      ),
      payees: mergeRecords(local.data.payees, remote.data.payees),
      labels: mergeRecords(local.data.labels, remote.data.labels),
      transactions: mergeRecords(
        local.data.transactions,
        remote.data.transactions,
      ),
      scheduledTransactions: mergeRecords(
        local.data.scheduledTransactions,
        remote.data.scheduledTransactions,
      ),
      occurrenceRecords: mergeRecords(
        local.data.occurrenceRecords,
        remote.data.occurrenceRecords,
      ),
      settings: mergeRecords(local.data.settings, remote.data.settings),
    },
  };
}

async function readRemoteBackup(
  drive: SyncDrive,
  manifest: SyncManifest,
  exportedAt: string,
): Promise<BackupDocument> {
  const remote = emptyBackup(exportedAt);
  for (const [name, entry] of Object.entries(manifest.files)) {
    const file = await drive.getFile(name);
    if (!file) {
      throw new CorruptDataError(`Drive file ${name} is missing`);
    }
    const parsed = parseJson(file.content);
    assertSchemaVersion(parsed);

    if (name === "accounts.json") {
      const data = accountsFileSchema.parse(parsed);
      remote.data.accounts = mergeRecords(remote.data.accounts, data.records);
    } else if (name === "categories.json") {
      const data = categoriesFileSchema.parse(parsed);
      for (const record of data.records) {
        if ("kind" in record && "groupId" in record) {
          remote.data.categories = mergeRecords(remote.data.categories, [record]);
        } else if ("kind" in record) {
          remote.data.categoryGroups = mergeRecords(
            remote.data.categoryGroups,
            [record],
          );
        }
      }
    } else if (name === "payees.json") {
      const data = payeesFileSchema.parse(parsed);
      for (const record of data.records) {
        if ("groupId" in record || "builtIn" in record) {
          remote.data.payees = mergeRecords(remote.data.payees, [record]);
        } else {
          remote.data.payeeGroups = mergeRecords(
            remote.data.payeeGroups,
            [record],
          );
        }
      }
    } else if (name === "labels.json") {
      const data = labelsFileSchema.parse(parsed);
      remote.data.labels = mergeRecords(remote.data.labels, data.records);
    } else if (name === "schedules.json") {
      const data = schedulesFileSchema.parse(parsed);
      for (const record of data.records) {
        if ("scheduleType" in record) {
          remote.data.scheduledTransactions = mergeRecords(
            remote.data.scheduledTransactions,
            [record],
          );
        } else {
          remote.data.occurrenceRecords = mergeRecords(
            remote.data.occurrenceRecords,
            [record],
          );
        }
      }
    } else if (name === "settings.json") {
      const data = settingsFileSchema.parse(parsed);
      remote.data.settings = mergeRecords(remote.data.settings, data.records);
    } else if (/^transactions-\d{4}-\d{2}\.json$/.test(name)) {
      const data = transactionFileSchema.parse(parsed);
      remote.data.transactions = mergeRecords(
        remote.data.transactions,
        data.records,
      );
    } else if (!name.startsWith("backups/")) {
      throw new CorruptDataError(`Unknown manifest file ${name}`);
    }

    if (entry.revision.length === 0) {
      throw new CorruptDataError(`Manifest entry ${name} has no revision`);
    }
  }

  return remote;
}

function utcMonth(createdAt: string): string {
  return createdAt.slice(0, 7);
}

export async function runSync(
  database: LocaledgerDatabase,
  drive: SyncDrive,
  deviceId: string,
  options: SyncOptions = {},
): Promise<SyncResult> {
  const now = options.now ?? (() => new Date());
  const maxRetries = options.maxRetries ?? 3;
  const exportedAt = toUtcIso(now());
  const localJson = await exportBackup(database, now());
  const local = parseBackupJson(localJson);

  let uploadedFiles = 0;
  let merged = local;
  let firstSyncConfirmed = false;

  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const manifest = await drive.getManifest();
    let validatedManifest: SyncManifest | undefined;
    if (manifest) {
      try {
        validatedManifest = syncManifestSchema.parse(manifest);
      } catch {
        throw new CorruptDataError("The Drive manifest failed validation");
      }
      assertSchemaVersion(manifest);
    }

    let remote: BackupDocument | undefined;
    if (validatedManifest) {
      remote = await readRemoteBackup(drive, validatedManifest, exportedAt);
      merged = mergeBackupDocuments(local, remote);
    }

    const firstSync = classifyFirstSync(local, remote);
    if (
      firstSync.classification === "both_populated" &&
      !firstSyncConfirmed
    ) {
      const confirmed =
        options.confirmBothPopulated === undefined
          ? true
          : await options.confirmBothPopulated(firstSync);
      if (!confirmed) {
        throw new SyncCancelledError();
      }
      firstSyncConfirmed = true;
    }

    const validMerged = parseBackupJson(JSON.stringify(merged));
    await createLocalSnapshot(database, {
      now,
      snapshotsToKeep: options.snapshotsToKeep,
    });
    if (remote) {
      await createRemoteSnapshot(drive, {
        schemaVersion: LOCAL_SCHEMA_VERSION,
        snapshot: remote,
      });
    } else {
      await createRemoteSnapshot(drive, {
        schemaVersion: LOCAL_SCHEMA_VERSION,
        snapshot: local,
      });
    }

    await restoreBackup(database, JSON.stringify(validMerged), {
      now,
      snapshotsToKeep: options.snapshotsToKeep,
    });

    const remoteManifestBeforePush = await drive.getManifest();
    if (
      JSON.stringify(remoteManifestBeforePush) !==
      JSON.stringify(validatedManifest)
    ) {
      if (attempt + 1 === maxRetries) {
        throw new ConflictError();
      }
      continue;
    }

    const files = new Map<string, string>();
    files.set(
      "accounts.json",
      JSON.stringify({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: validMerged.data.accounts,
      }),
    );
    files.set(
      "categories.json",
      JSON.stringify({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: [
          ...validMerged.data.categoryGroups,
          ...validMerged.data.categories,
        ],
      }),
    );
    files.set(
      "payees.json",
      JSON.stringify({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: [
          ...validMerged.data.payeeGroups,
          ...validMerged.data.payees,
        ],
      }),
    );
    files.set(
      "labels.json",
      JSON.stringify({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: validMerged.data.labels,
      }),
    );
    files.set(
      "schedules.json",
      JSON.stringify({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: [
          ...validMerged.data.scheduledTransactions,
          ...validMerged.data.occurrenceRecords,
        ],
      }),
    );
    files.set(
      "settings.json",
      JSON.stringify({
        schemaVersion: LOCAL_SCHEMA_VERSION,
        records: validMerged.data.settings,
      }),
    );

    const transactionShards = new Map<
      string,
      (typeof validMerged.data.transactions)[number][]
    >();
    for (const transaction of validMerged.data.transactions) {
      const name = `transactions-${utcMonth(transaction.createdAt)}.json`;
      transactionShards.set(name, [
        ...(transactionShards.get(name) ?? []),
        transaction,
      ]);
    }
    for (const [name, records] of transactionShards) {
      files.set(
        name,
        JSON.stringify({ schemaVersion: LOCAL_SCHEMA_VERSION, records }),
      );
    }

    const nextManifest: SyncManifest = {
      schemaVersion: LOCAL_SCHEMA_VERSION,
      files: {},
      devices: {
        [deviceId]: { lastSyncAt: exportedAt },
      },
    };

    for (const [name, content] of files) {
      const uploaded = await drive.putFile(name, content);
      uploadedFiles += 1;
      nextManifest.files[name] = {
        driveFileId: name,
        revision: uploaded.revision,
        updatedAt: uploaded.updatedAt,
      };
    }

    await drive.putManifest(syncManifestSchema.parse(nextManifest));
    return { status: "synced", merged: validMerged, uploadedFiles };
  }

  throw new ConflictError();
}
