import { z } from "zod";

import { backupDocumentSchema } from "@/data/backup";
import { LOCAL_SCHEMA_VERSION } from "@/data/migrations";
import {
  accountSchema,
  categoryGroupSchema,
  categorySchema,
  labelSchema,
  occurrenceRecordSchema,
  payeeGroupSchema,
  payeeSchema,
  scheduledTransactionSchema,
  settingsSchema,
  transactionSchema,
} from "@/domain/schemas";
import { utcIsoSchema } from "@/domain/ids";

export const syncManifestEntrySchema = z
  .object({
    driveFileId: z.string().min(1),
    revision: z.string().min(1),
    updatedAt: utcIsoSchema,
  })
  .strict();

export const syncManifestSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    files: z.record(z.string(), syncManifestEntrySchema),
    devices: z.record(
      z.string(),
      z
        .object({
          lastSyncAt: utcIsoSchema,
        })
        .strict(),
    ),
  })
  .strict();

export type SyncManifest = z.infer<typeof syncManifestSchema>;

export const entityFileSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    records: z.array(z.unknown()),
  })
  .strict();

export const accountsFileSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    records: z.array(accountSchema),
  })
  .strict();

export const categoriesFileSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    records: z.array(z.union([categoryGroupSchema, categorySchema])),
  })
  .strict();

export const payeesFileSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    records: z.array(z.union([payeeGroupSchema, payeeSchema])),
  })
  .strict();

export const labelsFileSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    records: z.array(labelSchema),
  })
  .strict();

export const schedulesFileSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    records: z.array(
      z.union([scheduledTransactionSchema, occurrenceRecordSchema]),
    ),
  })
  .strict();

export const settingsFileSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    records: z.array(settingsSchema),
  })
  .strict();

export const transactionFileSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    records: z.array(transactionSchema),
  })
  .strict();

export const snapshotFileSchema = z
  .object({
    schemaVersion: z.literal(LOCAL_SCHEMA_VERSION),
    snapshot: backupDocumentSchema,
  })
  .strict();

export type SnapshotFile = z.infer<typeof snapshotFileSchema>;

export class AuthError extends Error {
  constructor(message = "Sign in to resume Drive sync") {
    super(message);
    this.name = "AuthError";
  }
}

export class NetworkError extends Error {
  constructor(message = "Drive is unavailable") {
    super(message);
    this.name = "NetworkError";
  }
}

export class QuotaError extends Error {
  constructor(message = "Google Drive quota was exceeded") {
    super(message);
    this.name = "QuotaError";
  }
}

export class ConflictError extends Error {
  constructor(message = "The remote Drive state changed") {
    super(message);
    this.name = "ConflictError";
  }
}

export class CorruptDataError extends Error {
  constructor(message = "A Drive file failed validation") {
    super(message);
    this.name = "CorruptDataError";
  }
}

export class SchemaTooNewError extends Error {
  constructor(public readonly schemaVersion: number) {
    super(`Drive schema version ${schemaVersion} is newer than this app`);
    this.name = "SchemaTooNewError";
  }
}

export class SyncCancelledError extends Error {
  constructor(message = "Drive sync cancelled") {
    super(message);
    this.name = "SyncCancelledError";
  }
}
