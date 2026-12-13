import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";

import {
  createDatabase,
  ensureDatabaseReady,
  type LocaledgerDatabase,
} from "@/data/db";
import {
  createAccountRepository,
  createScheduleRepository,
  createTransactionRepository,
} from "@/data/repositories";
import {
  OccurrenceAlreadySkippedError,
  endSchedule,
  evaluateSchedules,
  pauseSchedule,
  resumeSchedule,
  recordScheduleOccurrence,
  skipScheduleOccurrence,
  updateEmiSchedule,
} from "@/data/scheduleEvaluation";
import {
  createOccurrenceRecordId,
  createScheduledTransactionId,
} from "@/domain/ids";
import { toPaise } from "@/domain/money";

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

async function createOneTimeSchedule(
  database: LocaledgerDatabase,
  options: { autoRecord: boolean },
) {
  const accounts = createAccountRepository(database);
  const schedules = createScheduleRepository(database);
  const account = await accounts.create({
    name: "Cash",
    type: "cash",
    openingDate: "2026-11-26T00:00:00.000Z",
    startingBalance: toPaise(0),
    currency: "INR",
    note: "",
    hideFromTransactions: false,
    hideFromReports: false,
  });

  return schedules.create({
    scheduleType: "one_time",
    template: {
      title: "Due rent",
      occurredAt: "2026-11-26T10:00:00.000Z",
      currency: "INR",
      splits: [
        {
          id: "60000000-0000-4000-8000-000000000001",
          type: "expense",
          amount: toPaise(2500),
          accountId: account.id,
          note: "",
        },
      ],
      labelIds: [],
      status: "cleared",
      note: "",
    },
    recurrence: { type: "once" },
    startAt: "2026-11-26T10:00:00.000Z",
    autoRecord: options.autoRecord,
    status: "active",
  });
}

describe("schedule evaluation", () => {
  it("auto-records a due occurrence once with deterministic IDs", async () => {
    const database = await setupDatabase("schedule-evaluation-idempotency");
    const schedule = await createOneTimeSchedule(database, {
      autoRecord: true,
    });
    const evaluationOptions = {
      now: () => new Date("2026-11-26T12:00:00.000Z"),
      timeZone: "UTC",
    };

    const first = await evaluateSchedules(database, evaluationOptions);
    const second = await evaluateSchedules(database, evaluationOptions);

    expect(first).toMatchObject({
      schedulesEvaluated: 1,
      transactionsRecorded: 1,
    });
    expect(second.transactionsRecorded).toBe(0);

    const transactionId = createScheduledTransactionId(
      schedule.id,
      schedule.startAt,
    );
    const occurrenceId = createOccurrenceRecordId(
      schedule.id,
      schedule.startAt,
    );
    expect(await database.transactions.get(transactionId)).toMatchObject({
      title: "Due rent",
      occurredAt: schedule.startAt,
      scheduleId: schedule.id,
      occurrenceAt: schedule.startAt,
    });
    expect(await database.occurrenceRecords.get(occurrenceId)).toMatchObject({
      outcome: "recorded",
      transactionId,
    });
    expect(
      (await database.scheduledTransactions.get(schedule.id))?.status,
    ).toBe("completed");
  });

  it("waits for future starts without evaluating an invalid range", async () => {
    const database = await setupDatabase("schedule-evaluation-future-start");
    const schedule = await createOneTimeSchedule(database, {
      autoRecord: true,
    });
    const schedules = createScheduleRepository(database);
    await schedules.update(schedule.id, {
      startAt: "2026-12-01T10:00:00.000Z",
      template: {
        ...schedule.template,
        occurredAt: "2026-12-01T10:00:00.000Z",
      },
    });

    await expect(
      evaluateSchedules(database, {
        now: () => new Date("2026-11-27T10:00:00.000Z"),
        timeZone: "UTC",
      }),
    ).resolves.toMatchObject({
      schedulesEvaluated: 0,
      transactionsRecorded: 0,
    });
    expect(await database.transactions.count()).toBe(0);
    expect(
      (await database.scheduledTransactions.get(schedule.id))?.status,
    ).toBe("active");
  });

  it("auto-records one EMI schedule using each due instalment's breakdown", async () => {
    const database = await setupDatabase("schedule-evaluation-emi-series");
    const accounts = createAccountRepository(database);
    const schedules = createScheduleRepository(database);
    const paymentAccount = await accounts.create({
      name: "Payment",
      type: "savings",
      openingDate: "2026-01-01T00:00:00.000Z",
      startingBalance: toPaise(0),
      currency: "INR",
      note: "",
      hideFromTransactions: false,
      hideFromReports: false,
    });
    const loanAccount = await accounts.create({
      name: "Loan",
      type: "loan",
      openingDate: "2026-01-01T00:00:00.000Z",
      startingBalance: toPaise(0),
      currency: "INR",
      note: "",
      hideFromTransactions: false,
      hideFromReports: false,
    });
    const schedule = await schedules.create({
      scheduleType: "emi",
      template: {
        title: "Home loan",
        occurredAt: "2026-11-26T10:00:00.000Z",
        currency: "INR",
        splits: [
          {
            id: "60000000-0000-4000-8000-000000000001",
            type: "transfer",
            amount: toPaise(500),
            fromAccountId: paymentAccount.id,
            toAccountId: loanAccount.id,
            note: "Principal",
          },
          {
            id: "60000000-0000-4000-8000-000000000002",
            type: "expense",
            amount: toPaise(50),
            accountId: paymentAccount.id,
            categoryId: "20000000-0000-4000-8000-000000000002",
            note: "Interest",
          },
        ],
        labelIds: [],
        status: "cleared",
        note: "",
      },
      recurrence: { type: "every", n: 1, unit: "month" },
      startAt: "2026-11-26T10:00:00.000Z",
      maxEntries: 2,
      autoRecord: true,
      status: "active",
      seriesId: "70000000-0000-4000-8000-000000000001",
      emi: {
        principalAccountId: paymentAccount.id,
        loanAccountId: loanAccount.id,
        interestCategoryId: "20000000-0000-4000-8000-000000000002",
        taxCategoryId: "20000000-0000-4000-8000-000000000003",
        installments: [
          {
            index: 0,
            dueAt: "2026-11-26T10:00:00.000Z",
            principal: toPaise(500),
            interest: toPaise(50),
            tax: toPaise(0),
          },
          {
            index: 1,
            dueAt: "2026-12-26T10:00:00.000Z",
            principal: toPaise(550),
            interest: toPaise(40),
            tax: toPaise(10),
          },
        ],
      },
    });

    const first = await evaluateSchedules(database, {
      now: () => new Date("2026-11-27T10:00:00.000Z"),
      timeZone: "UTC",
    });
    expect(first.transactionsRecorded).toBe(1);
    expect(await database.scheduledTransactions.count()).toBe(1);
    const firstTransaction = (
      await database.transactions
        .filter((transaction) => transaction.scheduleId === schedule.id)
        .toArray()
    ).find(
      (transaction) =>
        transaction.occurrenceAt === "2026-11-26T10:00:00.000Z",
    );
    expect(firstTransaction).toMatchObject({
      title: "Home loan - Instalment 1",
      occurredAt: "2026-11-26T10:00:00.000Z",
      splits: expect.arrayContaining([
        expect.objectContaining({ type: "transfer", amount: toPaise(500) }),
        expect.objectContaining({ type: "expense", amount: toPaise(50) }),
      ]),
    });

    await expect(
      updateEmiSchedule(database, schedule.id, {
        title: "Changed loan",
        autoRecord: true,
        installments: [
          {
            index: 0,
            principal: toPaise(501),
            interest: toPaise(50),
            tax: toPaise(0),
          },
          {
            index: 1,
            principal: toPaise(549),
            interest: toPaise(40),
            tax: toPaise(10),
          },
        ],
      }),
    ).rejects.toThrow("Recorded or skipped instalments cannot be changed");
    await expect(
      updateEmiSchedule(database, schedule.id, {
        title: "Changed loan",
        autoRecord: true,
        installments: [
          {
            index: 0,
            principal: toPaise(500),
            interest: toPaise(50),
            tax: toPaise(0),
          },
          {
            index: 1,
            principal: toPaise(551),
            interest: toPaise(40),
            tax: toPaise(10),
          },
        ],
      }),
    ).rejects.toThrow("The EMI principal total cannot be changed");
    const updatedSchedule = await updateEmiSchedule(database, schedule.id, {
      title: "Updated home loan",
      autoRecord: true,
      installments: [
        {
          index: 0,
          principal: toPaise(500),
          interest: toPaise(50),
          tax: toPaise(0),
        },
        {
          index: 1,
          principal: toPaise(550),
          interest: toPaise(45),
          tax: toPaise(10),
        },
      ],
    });
    const updatedFirstInstallment =
      updatedSchedule.emi && "installments" in updatedSchedule.emi
        ? updatedSchedule.emi.installments[0]
        : undefined;
    expect(updatedFirstInstallment).toMatchObject({
      dueAt: "2026-11-26T10:00:00.000Z",
      principal: toPaise(500),
      interest: toPaise(50),
      tax: toPaise(0),
    });
    expect(
      await database.transactions.get(
        createScheduledTransactionId(schedule.id, "2026-11-26T10:00:00.000Z"),
      ),
    ).toMatchObject({ title: "Home loan - Instalment 1" });

    const second = await evaluateSchedules(database, {
      now: () => new Date("2026-12-27T10:00:00.000Z"),
      timeZone: "UTC",
    });
    expect(second.transactionsRecorded).toBe(1);
    const transactions = await database.transactions
      .filter((transaction) => transaction.scheduleId === schedule.id)
      .toArray();
    expect(transactions).toHaveLength(2);
    expect(
      transactions.find(
        (transaction) =>
          transaction.occurrenceAt === "2026-12-26T10:00:00.000Z",
      ),
    ).toMatchObject({
      title: "Updated home loan - Instalment 2",
      occurredAt: "2026-12-26T10:00:00.000Z",
      splits: expect.arrayContaining([
        expect.objectContaining({ type: "transfer", amount: toPaise(550) }),
        expect.objectContaining({ type: "expense", amount: toPaise(45) }),
        expect.objectContaining({ type: "expense", amount: toPaise(10) }),
      ]),
    });
    expect(
      (await database.scheduledTransactions.get(schedule.id))?.status,
    ).toBe("completed");
  });

  it("edits a legacy EMI instalment without changing its principal", async () => {
    const database = await setupDatabase("schedule-evaluation-legacy-emi-edit");
    const schedule = await createOneTimeSchedule(database, {
      autoRecord: false,
    });
    const schedules = createScheduleRepository(database);
    const accounts = createAccountRepository(database);
    const loanAccount = await accounts.create({
      name: "Loan",
      type: "loan",
      openingDate: "2026-01-01T00:00:00.000Z",
      startingBalance: toPaise(0),
      currency: "INR",
      note: "",
      hideFromTransactions: false,
      hideFromReports: false,
    });
    const originalSplit = schedule.template.splits[0];
    if (!originalSplit || originalSplit.type !== "expense") {
      throw new Error("Expected an expense split in the fixture");
    }
    await schedules.update(schedule.id, {
      scheduleType: "emi",
      template: {
        ...schedule.template,
        title: "Legacy loan - Instalment 1",
        splits: [
          {
            id: "60000000-0000-4000-8000-000000000003",
            type: "transfer",
            amount: toPaise(500),
            fromAccountId: originalSplit.accountId,
            toAccountId: loanAccount.id,
            note: "Principal",
          },
          {
            id: "60000000-0000-4000-8000-000000000004",
            type: "expense",
            amount: toPaise(50),
            accountId: originalSplit.accountId,
            categoryId: "20000000-0000-4000-8000-000000000002",
            note: "Interest",
          },
        ],
      },
      emi: {
        index: 0,
        principal: toPaise(500),
        interest: toPaise(50),
        tax: toPaise(0),
      },
      seriesId: "70000000-0000-4000-8000-000000000001",
    });

    await updateEmiSchedule(database, schedule.id, {
      title: "Legacy loan",
      autoRecord: true,
      installments: [
        {
          index: 0,
          principal: toPaise(500),
          interest: toPaise(75),
          tax: toPaise(0),
        },
      ],
    });

    expect(await database.scheduledTransactions.get(schedule.id)).toMatchObject(
      {
        template: {
          title: "Legacy loan",
          splits: expect.arrayContaining([
            expect.objectContaining({ type: "transfer", amount: toPaise(500) }),
            expect.objectContaining({ type: "expense", amount: toPaise(75) }),
          ]),
        },
        emi: {
          index: 0,
          principal: toPaise(500),
          interest: toPaise(75),
          tax: toPaise(0),
        },
        autoRecord: true,
      },
    );
  });

  it("skips a non-auto occurrence once and rejects a later record", async () => {
    const database = await setupDatabase("schedule-evaluation-manual-skip");
    const schedule = await createOneTimeSchedule(database, {
      autoRecord: false,
    });

    const first = await skipScheduleOccurrence(
      database,
      schedule.id,
      schedule.startAt,
      { now: () => new Date("2026-11-26T12:00:00.000Z") },
    );
    const second = await skipScheduleOccurrence(
      database,
      schedule.id,
      schedule.startAt,
      { now: () => new Date("2026-11-26T13:00:00.000Z") },
    );

    expect(first.id).toBe(second.id);
    expect(first.outcome).toBe("skipped");
    expect(
      (await database.scheduledTransactions.get(schedule.id))?.status,
    ).toBe("completed");
    await expect(
      recordScheduleOccurrence(
        database,
        schedule.id,
        schedule.startAt,
        undefined,
        { now: () => new Date("2026-11-26T14:00:00.000Z") },
      ),
    ).rejects.toBeInstanceOf(OccurrenceAlreadySkippedError);
  });

  it("records a non-auto occurrence from the schedule template", async () => {
    const database = await setupDatabase("schedule-evaluation-manual-record");
    const schedule = await createOneTimeSchedule(database, {
      autoRecord: false,
    });
    const transactions = createTransactionRepository(database);

    const { transaction, occurrence } = await recordScheduleOccurrence(
      database,
      schedule.id,
      schedule.startAt,
      undefined,
      { now: () => new Date("2026-11-26T12:00:00.000Z") },
    );

    expect(occurrence.outcome).toBe("recorded");
    expect(await transactions.get(transaction.id)).toMatchObject({
      scheduleId: schedule.id,
      occurrenceAt: schedule.startAt,
    });
    expect(
      (await database.scheduledTransactions.get(schedule.id))?.status,
    ).toBe("completed");
  });

  it("completes a recurring schedule after recording its last configured entry", async () => {
    const database = await setupDatabase(
      "schedule-evaluation-recurring-complete",
    );
    const schedule = await createOneTimeSchedule(database, {
      autoRecord: false,
    });
    const schedules = createScheduleRepository(database);
    await schedules.update(schedule.id, {
      scheduleType: "recurring",
      recurrence: { type: "every", n: 1, unit: "month" },
      maxEntries: 1,
    });

    await evaluateSchedules(database, {
      now: () => new Date("2026-11-27T12:00:00.000Z"),
      timeZone: "UTC",
    });
    expect(
      (await database.scheduledTransactions.get(schedule.id))?.status,
    ).toBe("active");

    await recordScheduleOccurrence(
      database,
      schedule.id,
      schedule.startAt,
      undefined,
      { now: () => new Date("2026-11-26T12:00:00.000Z") },
    );

    expect(await database.scheduledTransactions.get(schedule.id)).toMatchObject(
      {
        status: "completed",
        lastEvaluatedAt: "2026-11-26T12:00:00.000Z",
        updatedAt: "2026-11-26T12:00:00.000Z",
      },
    );
  });

  it("pauses and ends schedules with updated UTC timestamps", async () => {
    const database = await setupDatabase("schedule-evaluation-status");
    const schedule = await createOneTimeSchedule(database, {
      autoRecord: false,
    });

    const paused = await pauseSchedule(database, schedule.id, {
      now: () => new Date("2026-11-26T12:00:00.000Z"),
    });
    expect(paused.status).toBe("paused");

    const resumed = await resumeSchedule(database, schedule.id, {
      now: () => new Date("2026-11-26T12:30:00.000Z"),
    });
    expect(resumed.status).toBe("active");

    const ended = await endSchedule(database, schedule.id, {
      now: () => new Date("2026-11-26T13:00:00.000Z"),
    });
    expect(ended).toMatchObject({
      status: "completed",
      endAt: "2026-11-26T13:00:00.000Z",
      updatedAt: "2026-11-26T13:00:00.000Z",
    });
  });
});
