import type { LocaledgerDatabase } from "@/data/db";
import {
  assertOccurrenceReferencesAvailable,
  assertScheduleReferencesAvailable,
  assertTransactionReferencesAvailable,
} from "@/data/referenceIntegrity";
import {
  createDeterministicUuid,
  createOccurrenceRecordId,
  createScheduledTransactionId,
  toUtcIso,
} from "@/domain/ids";
import { sumPaise } from "@/domain/money";
import { occurrences } from "@/domain/recurrence";
import { SEED_IDS } from "@/data/seed";
import {
  occurrenceRecordSchema,
  scheduledTransactionSchema,
  transactionSchema,
} from "@/domain/schemas";
import type {
  OccurrenceRecord,
  ScheduledTransaction,
  Transaction,
} from "@/domain/types";

export interface ScheduleEvaluationOptions {
  now?: () => Date;
  timeZone?: string;
}

export interface ScheduleEvaluationResult {
  schedulesEvaluated: number;
  transactionsRecorded: number;
  occurrencesSkipped: number;
}

export class OccurrenceAlreadyRecordedError extends Error {
  constructor() {
    super("Occurrence has already been recorded");
    this.name = "OccurrenceAlreadyRecordedError";
  }
}

export class OccurrenceAlreadySkippedError extends Error {
  constructor() {
    super("Occurrence has already been skipped");
    this.name = "OccurrenceAlreadySkippedError";
  }
}

type EmiSeries = Extract<
  NonNullable<ScheduledTransaction["emi"]>,
  { installments: unknown[] }
>;
type EmiSeriesInstallment = EmiSeries["installments"][number];

export type EmiScheduleEdit = {
  title: string;
  autoRecord: boolean;
  installments: Array<
    Pick<EmiSeriesInstallment, "index" | "principal" | "interest" | "tax">
  >;
};

function updateLegacyEmiSplits(
  schedule: ScheduledTransaction,
  amounts: EmiScheduleEdit["installments"][number],
): ScheduledTransaction["template"]["splits"] {
  const transfer = schedule.template.splits.find(
    (split) => split.type === "transfer",
  );
  if (!transfer || transfer.type !== "transfer") {
    throw new Error("Legacy EMI entry is missing its principal transfer");
  }
  const interest = schedule.template.splits.find(
    (split) => split.type === "expense" && split.note === "Interest",
  );
  const tax = schedule.template.splits.find(
    (split) => split.type === "expense" && split.note === "Tax",
  );
  const updated: ScheduledTransaction["template"]["splits"] = [];
  for (const split of schedule.template.splits) {
    if (split.id === interest?.id) {
      if (amounts.interest > 0) {
        updated.push({ ...split, amount: amounts.interest });
      }
    } else if (split.id === tax?.id) {
      if (amounts.tax > 0) {
        updated.push({ ...split, amount: amounts.tax });
      }
    } else {
      updated.push(split);
    }
  }
  if (amounts.interest > 0 && !interest) {
    updated.push({
      id: createDeterministicUuid(
        `schedule-emi:${schedule.id}:${schedule.startAt}:interest`,
      ),
      type: "expense",
      amount: amounts.interest,
      accountId: transfer.fromAccountId,
      categoryId: SEED_IDS.interest,
      note: "Interest",
    });
  }
  if (amounts.tax > 0 && !tax) {
    updated.push({
      id: createDeterministicUuid(
        `schedule-emi:${schedule.id}:${schedule.startAt}:tax`,
      ),
      type: "expense",
      amount: amounts.tax,
      accountId: transfer.fromAccountId,
      categoryId: SEED_IDS.tax,
      note: "Tax",
    });
  }
  return updated;
}

function emiTemplateForOccurrence(
  schedule: ScheduledTransaction,
  occurrenceAt: string,
): ScheduledTransaction["template"] {
  const emi = schedule.emi;
  if (!emi || !("installments" in emi)) {
    return schedule.template;
  }
  const installment = emi.installments.find(
    (row) => row.dueAt === occurrenceAt,
  );
  if (!installment) {
    throw new Error(`EMI instalment is missing for ${occurrenceAt}`);
  }

  const splits: ScheduledTransaction["template"]["splits"] = [];
  if (installment.principal > 0) {
    splits.push({
      id: createDeterministicUuid(
        `schedule-emi:${schedule.id}:${occurrenceAt}:principal`,
      ),
      type: "transfer",
      amount: installment.principal,
      fromAccountId: emi.principalAccountId,
      toAccountId: emi.loanAccountId,
      note: "Principal",
    });
  }
  if (installment.interest > 0) {
    splits.push({
      id: createDeterministicUuid(
        `schedule-emi:${schedule.id}:${occurrenceAt}:interest`,
      ),
      type: "expense",
      amount: installment.interest,
      accountId: emi.principalAccountId,
      categoryId: emi.interestCategoryId,
      note: "Interest",
    });
  }
  if (installment.tax > 0) {
    splits.push({
      id: createDeterministicUuid(
        `schedule-emi:${schedule.id}:${occurrenceAt}:tax`,
      ),
      type: "expense",
      amount: installment.tax,
      accountId: emi.principalAccountId,
      categoryId: emi.taxCategoryId,
      note: "Tax",
    });
  }
  if (splits.length === 0) {
    throw new Error(`EMI instalment at ${occurrenceAt} has no payable amount`);
  }

  return {
    ...schedule.template,
    title: `${schedule.template.title} - Instalment ${installment.index + 1}`,
    occurredAt: occurrenceAt,
    splits,
  };
}

export function scheduleTemplateForOccurrence(
  schedule: ScheduledTransaction,
  occurrenceAt: string,
): ScheduledTransaction["template"] {
  return emiTemplateForOccurrence(schedule, occurrenceAt);
}

function deterministicSplitId(
  scheduleId: string,
  occurrenceAt: string,
  splitId: string,
): string {
  return createDeterministicUuid(
    `schedule-split:${scheduleId}:${occurrenceAt}:${splitId}`,
  );
}

function templateForOccurrence(
  schedule: ScheduledTransaction,
  occurrenceAt: string,
  template?: ScheduledTransaction["template"],
) {
  const source =
    template ?? scheduleTemplateForOccurrence(schedule, occurrenceAt);
  return {
    ...source,
    occurredAt: occurrenceAt,
    splits: source.splits.map((split) => ({
      ...split,
      id: deterministicSplitId(schedule.id, occurrenceAt, split.id),
    })),
  };
}

async function updateScheduleAfterOccurrence(
  database: LocaledgerDatabase,
  schedule: ScheduledTransaction,
  nowIso: string,
): Promise<void> {
  const outcomes = await database.occurrenceRecords
    .where("scheduleId")
    .equals(schedule.id)
    .toArray();
  const outcomeCount = outcomes
    .map((record) => occurrenceRecordSchema.parse(record))
    .filter((record) => !record.deleted).length;
  const completed =
    schedule.recurrence.type === "once" ||
    (schedule.maxEntries !== undefined && outcomeCount >= schedule.maxEntries);
  const updated = scheduledTransactionSchema.parse({
    ...schedule,
    status: completed ? "completed" : schedule.status,
    lastEvaluatedAt: completed ? nowIso : schedule.lastEvaluatedAt,
    updatedAt: nowIso,
  });
  await assertScheduleReferencesAvailable(database, updated);
  await database.scheduledTransactions.put(updated);
}

export async function evaluateSchedules(
  database: LocaledgerDatabase,
  options: ScheduleEvaluationOptions = {},
): Promise<ScheduleEvaluationResult> {
  const now = options.now?.() ?? new Date();
  const nowIso = toUtcIso(now);
  const timeZone =
    options.timeZone ??
    Intl.DateTimeFormat().resolvedOptions().timeZone ??
    "UTC";
  let schedulesEvaluated = 0;
  let transactionsRecorded = 0;

  const schedules = await database.scheduledTransactions
    .filter((record) => !record.deleted && record.status === "active")
    .toArray();

  for (const rawSchedule of schedules) {
    const schedule = scheduledTransactionSchema.parse(rawSchedule);
    const from = schedule.lastEvaluatedAt ?? schedule.startAt;
    if (new Date(from).getTime() > now.getTime()) {
      continue;
    }
    const dueAt =
      schedule.emi && "installments" in schedule.emi
        ? schedule.emi.installments
            .map((row) => row.dueAt)
            .filter((occurrenceAt) => occurrenceAt >= from && occurrenceAt <= nowIso)
        : occurrences(
            {
              recurrence: schedule.recurrence,
              startAt: schedule.startAt,
              endAt: schedule.endAt,
              maxEntries: schedule.maxEntries,
            },
            { from, to: nowIso, timeZone },
          );

    await database.transaction(
      "rw",
      [
        database.accounts,
        database.categories,
        database.payees,
        database.labels,
        database.transactions,
        database.occurrenceRecords,
        database.scheduledTransactions,
      ],
      async () => {
        const current = scheduledTransactionSchema.parse(
          await database.scheduledTransactions.get(schedule.id),
        );
        if (current.deleted || current.status !== "active") {
          return;
        }

        schedulesEvaluated += 1;
        for (const occurrenceAt of dueAt) {
          if (!schedule.autoRecord) {
            continue;
          }

          const transactionId = createScheduledTransactionId(
            schedule.id,
            occurrenceAt,
          );
          const occurrenceId = createOccurrenceRecordId(
            schedule.id,
            occurrenceAt,
          );
          const existingOccurrence =
            await database.occurrenceRecords.get(occurrenceId);
          const existingTransaction =
            await database.transactions.get(transactionId);
          if (existingOccurrence || existingTransaction) {
            continue;
          }

          const template = templateForOccurrence(current, occurrenceAt);
          const transaction = transactionSchema.parse({
            ...template,
            id: transactionId,
            createdAt: nowIso,
            updatedAt: nowIso,
            deleted: false,
            scheduleId: current.id,
            occurrenceAt,
          });
          await assertTransactionReferencesAvailable(database, transaction);
          await database.transactions.put(transaction);

          const occurrence = occurrenceRecordSchema.parse({
            id: occurrenceId,
            scheduleId: current.id,
            occurrenceAt,
            outcome: "recorded",
            transactionId,
            createdAt: nowIso,
            updatedAt: nowIso,
            deleted: false,
          });
          await assertOccurrenceReferencesAvailable(database, occurrence);
          await database.occurrenceRecords.put(occurrence);
          transactionsRecorded += 1;
        }

        const completed =
          current.recurrence.type === "once" &&
          dueAt.includes(current.startAt) &&
          current.autoRecord;
        const occurrenceRecords = (
          await database.occurrenceRecords
            .where("scheduleId")
            .equals(current.id)
            .toArray()
        )
          .map((record) => occurrenceRecordSchema.parse(record))
          .filter((record) => !record.deleted);
        const occurrenceCount = occurrenceRecords.length;
        const endedByLimit =
          current.maxEntries !== undefined &&
          occurrenceCount >= current.maxEntries;
        const occurrencesThroughNow =
          current.emi && "installments" in current.emi
            ? current.emi.installments.filter((row) => row.dueAt <= nowIso)
            : occurrences(
                {
                  recurrence: current.recurrence,
                  startAt: current.startAt,
                  endAt: current.endAt,
                  maxEntries: current.maxEntries,
                },
                { to: nowIso, timeZone },
              );
        const endedByDate =
          current.endAt !== undefined &&
          current.endAt <= nowIso &&
          occurrenceCount >= occurrencesThroughNow.length;

        const updated = scheduledTransactionSchema.parse({
          ...current,
          lastEvaluatedAt: nowIso,
          updatedAt: nowIso,
          status:
            completed || endedByLimit || endedByDate
              ? "completed"
              : current.status,
        });
        await assertScheduleReferencesAvailable(database, updated);
        await database.scheduledTransactions.put(updated);
      },
    );
  }

  return {
    schedulesEvaluated,
    transactionsRecorded,
    occurrencesSkipped: 0,
  };
}

export async function recordScheduleOccurrence(
  database: LocaledgerDatabase,
  scheduleId: string,
  occurrenceAt: string,
  templateOverride?: ScheduledTransaction["template"],
  options: ScheduleEvaluationOptions = {},
): Promise<{ transaction: Transaction; occurrence: OccurrenceRecord }> {
  const nowIso = toUtcIso(options.now?.() ?? new Date());
  const transactionId = createScheduledTransactionId(scheduleId, occurrenceAt);
  const occurrenceId = createOccurrenceRecordId(scheduleId, occurrenceAt);

  return database.transaction(
    "rw",
    [
      database.accounts,
      database.categories,
      database.payees,
      database.labels,
      database.transactions,
      database.occurrenceRecords,
      database.scheduledTransactions,
    ],
    async () => {
      const schedule = scheduledTransactionSchema.parse(
        await database.scheduledTransactions.get(scheduleId),
      );
      if (schedule.deleted) {
        throw new Error("Cannot record an occurrence for a deleted schedule");
      }

      const existing = await database.occurrenceRecords.get(occurrenceId);
      if (existing) {
        const occurrence = occurrenceRecordSchema.parse(existing);
        if (occurrence.outcome === "skipped") {
          throw new OccurrenceAlreadySkippedError();
        }
        await updateScheduleAfterOccurrence(database, schedule, nowIso);
        const transaction = transactionSchema.parse(
          await database.transactions.get(transactionId),
        );
        return { transaction, occurrence };
      }

      const template = templateForOccurrence(
        schedule,
        occurrenceAt,
        templateOverride,
      );
      const transaction = transactionSchema.parse({
        ...template,
        id: transactionId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deleted: false,
        scheduleId,
        occurrenceAt,
      });
      await assertTransactionReferencesAvailable(database, transaction);
      await database.transactions.put(transaction);

      const occurrence = occurrenceRecordSchema.parse({
        id: occurrenceId,
        scheduleId,
        occurrenceAt,
        outcome: "recorded",
        transactionId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deleted: false,
      });
      await assertOccurrenceReferencesAvailable(database, occurrence);
      await database.occurrenceRecords.put(occurrence);
      await updateScheduleAfterOccurrence(database, schedule, nowIso);
      return { transaction, occurrence };
    },
  );
}

export async function skipScheduleOccurrence(
  database: LocaledgerDatabase,
  scheduleId: string,
  occurrenceAt: string,
  options: ScheduleEvaluationOptions = {},
): Promise<OccurrenceRecord> {
  const nowIso = toUtcIso(options.now?.() ?? new Date());
  const occurrenceId = createOccurrenceRecordId(scheduleId, occurrenceAt);

  return database.transaction(
    "rw",
    [
      database.accounts,
      database.categories,
      database.payees,
      database.labels,
      database.scheduledTransactions,
      database.occurrenceRecords,
      database.transactions,
    ],
    async () => {
      const schedule = scheduledTransactionSchema.parse(
        await database.scheduledTransactions.get(scheduleId),
      );
      if (schedule.deleted) {
        throw new Error("Cannot skip an occurrence for a deleted schedule");
      }

      const existing = await database.occurrenceRecords.get(occurrenceId);
      if (existing) {
        const occurrence = occurrenceRecordSchema.parse(existing);
        if (occurrence.outcome === "recorded") {
          throw new OccurrenceAlreadyRecordedError();
        }
        await updateScheduleAfterOccurrence(database, schedule, nowIso);
        return occurrence;
      }

      const occurrence = occurrenceRecordSchema.parse({
        id: occurrenceId,
        scheduleId,
        occurrenceAt,
        outcome: "skipped",
        createdAt: nowIso,
        updatedAt: nowIso,
        deleted: false,
      });
      await assertOccurrenceReferencesAvailable(database, occurrence);
      await database.occurrenceRecords.put(occurrence);
      await updateScheduleAfterOccurrence(database, schedule, nowIso);
      return occurrence;
    },
  );
}

export async function updateEmiSchedule(
  database: LocaledgerDatabase,
  scheduleId: string,
  changes: EmiScheduleEdit,
  options: ScheduleEvaluationOptions = {},
): Promise<ScheduledTransaction> {
  const nowIso = toUtcIso(options.now?.() ?? new Date());
  return database.transaction(
    "rw",
    [
      database.scheduledTransactions,
      database.occurrenceRecords,
      database.accounts,
      database.categories,
      database.payees,
      database.labels,
    ],
    async () => {
      const schedule = scheduledTransactionSchema.parse(
        await database.scheduledTransactions.get(scheduleId),
      );
      if (schedule.deleted) {
        throw new Error("Cannot edit a deleted schedule");
      }
      const emiRecord = schedule.emi;
      if (!emiRecord) {
        throw new Error("This schedule is not an editable EMI schedule");
      }
      const currentInstallments: EmiSeriesInstallment[] =
        "installments" in emiRecord
          ? emiRecord.installments
        : [
            {
              index: emiRecord.index,
              dueAt: schedule.startAt,
              principal: emiRecord.principal,
              interest: emiRecord.interest,
              tax: emiRecord.tax,
            },
          ];
      if (changes.installments.length !== currentInstallments.length) {
        throw new Error("EMI instalment count cannot be changed");
      }

      const occurrencesForSchedule = (
        await database.occurrenceRecords
          .where("scheduleId")
          .equals(scheduleId)
          .toArray()
      ).map((record) => occurrenceRecordSchema.parse(record));
      const handledDates = new Set(
        occurrencesForSchedule.map((record) => record.occurrenceAt),
      );
      const installments = currentInstallments.map((existing, index) => {
        const change = changes.installments[index];
        if (!change || change.index !== existing.index) {
          throw new Error("EMI instalment order cannot be changed");
        }
        if (
          handledDates.has(existing.dueAt) &&
          (change.principal !== existing.principal ||
            change.interest !== existing.interest ||
            change.tax !== existing.tax)
        ) {
          throw new Error("Recorded or skipped instalments cannot be changed");
        }
        if (
          !("installments" in emiRecord) &&
          change.principal !== existing.principal
        ) {
          throw new Error("Legacy EMI principal cannot be changed");
        }
        return {
          ...existing,
          principal: change.principal,
          interest: change.interest,
          tax: change.tax,
        };
      });
      const previousPrincipal = sumPaise(
        currentInstallments.map((row) => row.principal),
      );
      const nextPrincipal = sumPaise(
        installments.map((row) => row.principal),
      );
      let updatedEmi: ScheduledTransaction["emi"];
      let template: ScheduledTransaction["template"] = {
        ...schedule.template,
        title: changes.title,
      };
      if ("installments" in emiRecord) {
        if (nextPrincipal !== previousPrincipal) {
          throw new Error("The EMI principal total cannot be changed");
        }
        updatedEmi = { ...emiRecord, installments };
      } else {
        const installment = installments[0];
        if (!installment) {
          throw new Error("Legacy EMI instalment data is missing");
        }
        updatedEmi = {
          ...emiRecord,
          principal: installment.principal,
          interest: installment.interest,
          tax: installment.tax,
        };
        template = {
          ...template,
          splits: updateLegacyEmiSplits(schedule, installment),
        };
      }
      const updated = scheduledTransactionSchema.parse({
        ...schedule,
        template,
        autoRecord: changes.autoRecord,
        emi: updatedEmi,
        updatedAt: nowIso,
      });
      await assertScheduleReferencesAvailable(database, updated);
      await database.scheduledTransactions.put(updated);
      return updated;
    },
  );
}

export async function pauseSchedule(
  database: LocaledgerDatabase,
  scheduleId: string,
  options: ScheduleEvaluationOptions = {},
): Promise<ScheduledTransaction> {
  const nowIso = toUtcIso(options.now?.() ?? new Date());
  return updateScheduleStatus(database, scheduleId, "paused", nowIso);
}

export async function resumeSchedule(
  database: LocaledgerDatabase,
  scheduleId: string,
  options: ScheduleEvaluationOptions = {},
): Promise<ScheduledTransaction> {
  const nowIso = toUtcIso(options.now?.() ?? new Date());
  return updateScheduleStatus(database, scheduleId, "active", nowIso);
}

export async function endSchedule(
  database: LocaledgerDatabase,
  scheduleId: string,
  options: ScheduleEvaluationOptions = {},
): Promise<ScheduledTransaction> {
  const nowIso = toUtcIso(options.now?.() ?? new Date());
  return updateScheduleStatus(database, scheduleId, "completed", nowIso);
}

async function updateScheduleStatus(
  database: LocaledgerDatabase,
  scheduleId: string,
  status: "active" | "paused" | "completed",
  nowIso: string,
): Promise<ScheduledTransaction> {
  return database.transaction(
    "rw",
    [
      database.scheduledTransactions,
      database.accounts,
      database.categories,
      database.payees,
      database.labels,
    ],
    async () => {
      const schedule = scheduledTransactionSchema.parse(
        await database.scheduledTransactions.get(scheduleId),
      );
      if (schedule.deleted) {
        throw new Error("Cannot update a deleted schedule");
      }
      if (schedule.status === "completed" && status === "active") {
        throw new Error("Cannot resume a completed schedule");
      }
      const updated = scheduledTransactionSchema.parse({
        ...schedule,
        status,
        updatedAt: nowIso,
        endAt: status === "completed" ? nowIso : schedule.endAt,
      });
      await assertScheduleReferencesAvailable(database, updated);
      await database.scheduledTransactions.put(updated);
      return updated;
    },
  );
}
