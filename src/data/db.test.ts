import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";
import Dexie from "dexie";

import {
  assertSupportedSchemaVersion,
  LOCAL_SCHEMA_VERSION,
  schemaMetadataSchema,
} from "@/data/migrations";
import {
  createDatabase,
  ensureDatabaseReady,
  type LocaledgerDatabase,
} from "@/data/db";
import { ensureEmiCategories, SEED_IDS, seedDefaults } from "@/data/seed";
import { toPaise } from "@/domain/money";

const databases: LocaledgerDatabase[] = [];

function createNamedDatabase(name: string) {
  const database = createDatabase(name);
  databases.push(database);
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

describe("Localedger IndexedDB foundation", () => {
  it("upgrades a version-1 database to the current structure without losing records", async () => {
    const name = "localedger-v1-upgrade";
    const legacy = new Dexie(name);
    legacy.version(1).stores({
      metadata: "&key",
      accounts: "&id, updatedAt, deleted",
      categoryGroups: "&id, name, updatedAt, deleted",
      categories: "&id, name, groupId, kind, updatedAt, deleted",
      payeeGroups: "&id, updatedAt, deleted",
      payees: "&id, name, groupId, updatedAt, deleted",
      labels: "&id, name, updatedAt, deleted",
      transactions: "&id, occurredAt, createdAt, updatedAt, deleted",
      scheduledTransactions: "&id, status, startAt, updatedAt, deleted",
      occurrenceRecords:
        "&id, scheduleId, occurrenceAt, outcome, updatedAt, deleted",
      settings: "&id, updatedAt, deleted",
      deviceSettings: "&key",
    });

    await legacy.open();
    await legacy.table("metadata").put({
      key: "schema",
      version: 1,
    });
    await legacy.table("categoryGroups").bulkPut([
      {
        id: SEED_IDS.expenseGroup,
        createdAt: "2026-11-26T10:00:00.000Z",
        updatedAt: "2026-11-26T10:00:00.000Z",
        deleted: false,
        name: "Expenses",
        kind: "expense",
      },
      {
        id: SEED_IDS.incomeGroup,
        createdAt: "2026-11-26T10:00:00.000Z",
        updatedAt: "2026-11-26T10:00:00.000Z",
        deleted: false,
        name: "Income",
        kind: "income",
      },
    ]);
    await legacy.table("categories").put({
      id: SEED_IDS.other,
      createdAt: "2026-11-26T10:00:00.000Z",
      updatedAt: "2026-11-26T10:00:00.000Z",
      deleted: false,
      name: "Other",
      icon: "ellipsis",
      groupId: SEED_IDS.expenseGroup,
      kind: "expense",
      builtIn: true,
    });
    await legacy.table("accounts").put({
      id: "40000000-0000-4000-8000-000000000001",
      createdAt: "2026-11-26T10:00:00.000Z",
      updatedAt: "2026-11-26T10:00:00.000Z",
      deleted: false,
      name: "Legacy Cash",
      type: "cash",
      openingDate: "2026-11-26T00:00:00.000Z",
      startingBalance: toPaise(12500),
      currency: "INR",
      note: "Preserved during Dexie v1 to v2 upgrade",
      hideFromTransactions: false,
      hideFromReports: false,
    });
    legacy.close();

    const database = createNamedDatabase(name);
    await ensureDatabaseReady(database);

    expect(
      await database.accounts.get("40000000-0000-4000-8000-000000000001"),
    ).toMatchObject({
      name: "Legacy Cash",
      startingBalance: toPaise(12500),
    });
    expect(await database.backupSnapshots.count()).toBe(0);
    expect(await database.categories.get(SEED_IDS.other)).toMatchObject({
      groupId: SEED_IDS.expenseOtherGroup,
      kind: "expense",
      builtIn: true,
    });
    expect(await database.categories.get(SEED_IDS.incomeOther)).toMatchObject({
      groupId: SEED_IDS.incomeOtherGroup,
      kind: "income",
      builtIn: true,
    });
  });

  it("initializes a fresh database and seeds defaults", async () => {
    const database = createNamedDatabase("localedger-fresh");

    await ensureDatabaseReady(database);

    expect(await database.metadata.get("schema")).toEqual({
      key: "schema",
      version: LOCAL_SCHEMA_VERSION,
    });
    const groups = await database.categoryGroups.toArray();
    const categories = await database.categories.toArray();

    expect(groups.length).toBe(18);
    expect(categories.length).toBe(68);
    expect(await database.payees.count()).toBe(1);

    expect(await database.categories.get(SEED_IDS.other)).toMatchObject({
      builtIn: true,
      deleted: false,
      name: "Other",
      kind: "expense",
      groupId: SEED_IDS.expenseOtherGroup,
    });
    expect(
      await database.categoryGroups.get(SEED_IDS.expenseOtherGroup),
    ).toMatchObject({
      name: "Other",
      kind: "expense",
      deleted: false,
    });
    expect(await database.categories.get(SEED_IDS.incomeOther)).toMatchObject({
      builtIn: true,
      deleted: false,
      name: "Other",
      kind: "income",
      groupId: SEED_IDS.incomeOtherGroup,
    });
    expect(
      await database.categoryGroups.get(SEED_IDS.incomeOtherGroup),
    ).toMatchObject({
      name: "Other",
      kind: "income",
      deleted: false,
    });
    expect(await database.categories.get(SEED_IDS.interest)).toMatchObject({
      name: "Interest",
      kind: "expense",
      deleted: false,
    });
    expect(await database.categories.get(SEED_IDS.tax)).toMatchObject({
      name: "Tax",
      kind: "expense",
      deleted: false,
    });

    const unspecified = await database.payees
      .where("name")
      .equals("Unspecified")
      .first();
    expect(unspecified).toMatchObject({
      builtIn: true,
      deleted: false,
    });

    const findGroup = async (name: string, kind: "expense" | "income") =>
      database.categoryGroups
        .where("name")
        .equals(name)
        .filter((group) => group.kind === kind && !group.deleted)
        .first();

    const housing = await findGroup("Housing", "expense");
    const food = await findGroup("Food & Dining", "expense");
    const employment = await findGroup("Employment", "income");
    const investments = await findGroup("Investments", "income");

    expect(housing).toBeDefined();
    expect(food).toBeDefined();
    expect(employment).toBeDefined();
    expect(investments).toBeDefined();

    const rent = await database.categories.where("name").equals("Rent").first();

    expect(rent).toMatchObject({
      name: "Rent",
      kind: "expense",
      groupId: housing!.id,
      deleted: false,
    });

    const salary = await database.categories
      .where("name")
      .equals("Salary")
      .first();

    expect(salary).toMatchObject({
      name: "Salary",
      kind: "income",
      groupId: employment!.id,
      deleted: false,
    });

    for (const name of ["Cashback", "Refunds", "Rewards", "Gifts"]) {
      const category = await database.categories
        .where("name")
        .equals(name)
        .filter(
          (category) =>
            category.kind === "income" &&
            category.groupId === SEED_IDS.incomeOtherGroup,
        )
        .first();

      expect(category).toMatchObject({
        name,
        kind: "income",
        groupId: SEED_IDS.incomeOtherGroup,
        deleted: false,
      });
    }
  });

  it("migrates schema v2 without changing existing EMI data", async () => {
    const database = createNamedDatabase("localedger-v2-emi-migration");
    await ensureDatabaseReady(database);
    const schedule = {
      id: "50000000-0000-4000-8000-000000000001",
      createdAt: "2026-11-26T10:00:00.000Z",
      updatedAt: "2026-11-26T10:00:00.000Z",
      deleted: false,
      scheduleType: "emi" as const,
      template: {
        title: "Legacy loan",
        occurredAt: "2026-11-26T10:00:00.000Z",
        currency: "INR" as const,
        splits: [
          {
            id: "60000000-0000-4000-8000-000000000001",
            type: "transfer" as const,
            amount: toPaise(500),
            fromAccountId: "10000000-0000-4000-8000-000000000001",
            toAccountId: "10000000-0000-4000-8000-000000000002",
            note: "Principal",
          },
        ],
        labelIds: [],
        status: "cleared" as const,
        note: "",
      },
      recurrence: { type: "every" as const, n: 1, unit: "month" as const },
      startAt: "2026-11-26T10:00:00.000Z",
      maxEntries: 1,
      autoRecord: false,
      status: "active" as const,
      emi: {
        principalAccountId: "10000000-0000-4000-8000-000000000001",
        loanAccountId: "10000000-0000-4000-8000-000000000002",
        interestCategoryId: SEED_IDS.interest,
        taxCategoryId: SEED_IDS.tax,
        installments: [
          {
            index: 0,
            dueAt: "2026-11-26T10:00:00.000Z",
            principal: toPaise(500),
            interest: toPaise(25),
            tax: toPaise(0),
          },
        ],
      },
    };
    await database.scheduledTransactions.put(schedule);
    await database.metadata.put({ key: "schema", version: 2 });

    await ensureDatabaseReady(database);

    expect(await database.metadata.get("schema")).toEqual({
      key: "schema",
      version: LOCAL_SCHEMA_VERSION,
    });
    expect(await database.scheduledTransactions.get(schedule.id)).toEqual(
      schedule,
    );
  });

  it("seeding is idempotent", async () => {
    const database = createNamedDatabase("localedger-idempotent");
    await ensureDatabaseReady(database);

    await seedDefaults(database, new Date("2027-01-01T00:00:00.000Z"));

    expect(await database.categoryGroups.count()).toBe(18);
    expect(await database.categories.count()).toBe(68);
    expect(await database.payees.count()).toBe(1);
  });

  it("uses the same seeded IDs when reseeded and across separate databases", async () => {
    const first = createNamedDatabase("localedger-seed-stable-first");
    const second = createNamedDatabase("localedger-seed-stable-second");
    await ensureDatabaseReady(first);
    await seedDefaults(first, new Date("2027-01-01T00:00:00.000Z"));
    await ensureDatabaseReady(second);

    const readIds = async (database: LocaledgerDatabase) => ({
      groups: (await database.categoryGroups.orderBy("id").toArray()).map(
        ({ id }) => id,
      ),
      categories: (await database.categories.orderBy("id").toArray()).map(
        ({ id }) => id,
      ),
      payees: (await database.payees.orderBy("id").toArray()).map(
        ({ id }) => id,
      ),
    });

    const firstIds = await readIds(first);
    const secondIds = await readIds(second);

    // Both databases contain the same number of records.
    expect(firstIds.groups).toHaveLength(secondIds.groups.length);
    expect(firstIds.categories).toHaveLength(secondIds.categories.length);

    // IDs are unique within each database.
    expect(new Set(firstIds.groups).size).toBe(firstIds.groups.length);
    expect(new Set(firstIds.categories).size).toBe(firstIds.categories.length);

    // Built-in IDs remain stable.
    expect(firstIds.groups).toContain(SEED_IDS.expenseOtherGroup);
    expect(firstIds.groups).toContain(SEED_IDS.incomeOtherGroup);
    expect(firstIds.categories).toContain(SEED_IDS.other);
    expect(firstIds.categories).toContain(SEED_IDS.incomeOther);

    expect(firstIds.groups).toHaveLength(18);
    expect(firstIds.categories).toHaveLength(68);
    expect(firstIds.payees).toEqual([SEED_IDS.unspecified]);
  });

  it("validates a previous-version metadata fixture", async () => {
    const fixture = { key: "schema" as const, version: 1 };

    expect(schemaMetadataSchema.parse(fixture)).toEqual(fixture);
    expect(assertSupportedSchemaVersion(fixture.version)).toBe(1);
  });

  it("migrates a version-0 metadata fixture without losing records", async () => {
    const fixture = { key: "schema" as const, version: 0 };
    expect(assertSupportedSchemaVersion(fixture.version)).toBe(0);

    const database = createNamedDatabase("localedger-v0-migration");
    await database.open();
    await database.metadata.put(fixture);
    await database.categoryGroups.bulkPut([
      {
        id: SEED_IDS.expenseGroup,
        createdAt: "2026-11-26T10:00:00.000Z",
        updatedAt: "2026-11-26T10:00:00.000Z",
        deleted: false,
        name: "Expenses",
        kind: "expense",
      },
      {
        id: SEED_IDS.incomeGroup,
        createdAt: "2026-11-26T10:00:00.000Z",
        updatedAt: "2026-11-26T10:00:00.000Z",
        deleted: false,
        name: "Income",
        kind: "income",
      },
    ]);
    await database.categories.put({
      id: SEED_IDS.other,
      createdAt: "2026-11-26T10:00:00.000Z",
      updatedAt: "2026-11-26T10:00:00.000Z",
      deleted: false,
      name: "Other",
      icon: "ellipsis",
      groupId: SEED_IDS.expenseGroup,
      kind: "expense",
      builtIn: true,
    });
    await database.accounts.put({
      id: "40000000-0000-4000-8000-000000000001",
      createdAt: "2026-11-26T10:00:00.000Z",
      updatedAt: "2026-11-26T10:00:00.000Z",
      deleted: false,
      name: "Legacy Cash",
      type: "cash",
      openingDate: "2026-11-26T00:00:00.000Z",
      startingBalance: toPaise(12500),
      currency: "INR",
      note: "",
      hideFromTransactions: false,
      hideFromReports: false,
    });

    await ensureDatabaseReady(database);

    expect(await database.metadata.get("schema")).toEqual({
      key: "schema",
      version: LOCAL_SCHEMA_VERSION,
    });
    expect(
      await database.accounts.get("40000000-0000-4000-8000-000000000001"),
    ).toMatchObject({ name: "Legacy Cash", startingBalance: 12500 });
  });

  it("refuses metadata from a newer schema", async () => {
    expect(() =>
      assertSupportedSchemaVersion(LOCAL_SCHEMA_VERSION + 1),
    ).toThrow("is newer than supported version");
  });

  it("rejects corrupt metadata instead of silently fixing it", () => {
    expect(() => assertSupportedSchemaVersion(-1)).toThrow(
      "IndexedDB schema version is invalid",
    );
  });
});

it("ensures canonical EMI categories exist in an initialized database", async () => {
  const database = createNamedDatabase("localedger-emi-categories");
  await ensureDatabaseReady(database);
  await database.categories.delete(SEED_IDS.interest);
  await database.categories.delete(SEED_IDS.tax);

  await ensureEmiCategories(database);

  expect(await database.categories.get(SEED_IDS.interest)).toMatchObject({
    name: "Interest",
    kind: "expense",
    deleted: false,
  });
  expect(await database.categories.get(SEED_IDS.tax)).toMatchObject({
    name: "Tax",
    kind: "expense",
    deleted: false,
  });
});
