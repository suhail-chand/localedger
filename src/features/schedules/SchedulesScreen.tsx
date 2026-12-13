import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Plus } from "lucide-react";

import { Button } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Sheet } from "@/components/Sheet";
import { db, ensureDatabaseReady } from "@/data/db";
import { ensureEmiCategories } from "@/data/seed";
import {
  createAccountRepository,
  createCategoryGroupRepository,
  createCategoryRepository,
  createLabelRepository,
  createOccurrenceRepository,
  createPayeeGroupRepository,
  createPayeeRepository,
  createScheduleRepository,
  createSettingsRepository,
  endSchedule,
  pauseSchedule,
  resumeSchedule,
  recordScheduleOccurrence,
  skipScheduleOccurrence,
  scheduleTemplateForOccurrence,
  updateEmiSchedule,
} from "@/data/repositories";
import { SEED_IDS } from "@/data/seed";
import type { EmiInstalment } from "@/domain/emi";
import { buildIcsCalendar } from "@/domain/ics";
import { toUtcIso } from "@/domain/ids";
import type { ScheduledTransaction, Split, Transaction } from "@/domain/types";
import { TransactionForm } from "@/features/transactions/TransactionForm";
import type { EmiReviewCalculation } from "./EmiReview";
import { deliverIcsFile, type IcsDeliveryResult } from "./icsDelivery";
import { ScheduleFilters, type ScheduleFilterState } from "./ScheduleFilters";
import { ScheduleForm } from "./ScheduleForm";
import { ScheduleList } from "./ScheduleList";

const scheduleRepository = createScheduleRepository(db);
const occurrenceRepository = createOccurrenceRepository(db);
const accountRepository = createAccountRepository(db);
const categoryRepository = createCategoryRepository(db);
const categoryGroupRepository = createCategoryGroupRepository(db);
const payeeRepository = createPayeeRepository(db);
const payeeGroupRepository = createPayeeGroupRepository(db);
const labelRepository = createLabelRepository(db);
const settingsRepository = createSettingsRepository(db);

export function SchedulesScreen() {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<ScheduledTransaction>();
  const [formSession, setFormSession] = useState(0);
  const [deleting, setDeleting] = useState<ScheduledTransaction>();
  const [recordEditing, setRecordEditing] = useState<{
    schedule: ScheduledTransaction;
    occurrenceAt: string;
  }>();
  const [view, setView] = useState<"active" | "trash">("active");
  const [filters, setFilters] = useState<ScheduleFilterState>({
    sort: "next_due",
  });
  const [saveError, setSaveError] = useState("");
  const [actionError, setActionError] = useState("");
  const [delivery, setDelivery] = useState<{
    scheduleId: string;
    result: IcsDeliveryResult;
  } | null>(null);

  const data = useLiveQuery(async () => {
    try {
      return {
        schedules: await scheduleRepository.list(),
        allSchedules: await scheduleRepository.list(true),
        occurrences: await occurrenceRepository.list(true),
        accounts: await accountRepository.list(),
        categories: await categoryRepository.list(),
        categoryGroups: await categoryGroupRepository.list(),
        payees: await payeeRepository.list(),
        payeeGroups: await payeeGroupRepository.list(),
        labels: await labelRepository.list(),
        settings: await settingsRepository.list(),
        error: null,
      };
    } catch (caught) {
      return {
        schedules: null,
        allSchedules: null,
        occurrences: null,
        accounts: null,
        categories: null,
        categoryGroups: null,
        payees: null,
        payeeGroups: null,
        labels: null,
        settings: null,
        error:
          caught instanceof Error ? caught.message : "Unable to load schedules",
      };
    }
  }, []);

  const schedules = useMemo(() => data?.schedules ?? [], [data]);
  const allSchedules = useMemo(() => data?.allSchedules ?? [], [data]);
  const occurrences = useMemo(() => data?.occurrences ?? [], [data]);
  const accounts = useMemo(() => data?.accounts ?? [], [data]);
  const categories = useMemo(() => data?.categories ?? [], [data]);
  const categoryGroups = useMemo(() => data?.categoryGroups ?? [], [data]);
  const payees = useMemo(() => data?.payees ?? [], [data]);
  const payeeGroups = useMemo(() => data?.payeeGroups ?? [], [data]);
  const labels = useMemo(() => data?.labels ?? [], [data]);
  const leadMinutes =
    data?.settings?.find((setting) => !setting.deleted)?.reminderLeadMinutes ??
    1440;
  const trashedSchedules = allSchedules.filter((schedule) => schedule.deleted);

  function notifySchedulesChanged(): void {
    window.dispatchEvent(new Event("localedger:schedules-changed"));
  }

  function openCreate(): void {
    setFormSession((current) => current + 1);
    setEditing(undefined);
    setSaveError("");
    setSheetOpen(true);
  }

  function openEdit(schedule: ScheduledTransaction): void {
    setFormSession((current) => current + 1);
    setEditing(schedule);
    setSaveError("");
    setSheetOpen(true);
  }

  async function saveSchedule(schedule: ScheduledTransaction): Promise<void> {
    try {
      if (editing) await scheduleRepository.update(editing.id, schedule);
      else await scheduleRepository.create(schedule);
      notifySchedulesChanged();
      setSheetOpen(false);
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "Unable to save schedule";
      setSaveError(message);
      throw caught;
    }
  }

  async function createEmiSeries(
    title: string,
    autoRecord: boolean,
    approval: {
      principalAccountId: string;
      loanAccountId: string;
      breakdown: EmiInstalment[];
      dueDates: string[];
      calculation?: EmiReviewCalculation;
    },
    existing?: ScheduledTransaction,
  ): Promise<void> {
    try {
      await ensureDatabaseReady(db);
      await ensureEmiCategories(db);
      if (existing) {
        await updateEmiSchedule(db, existing.id, {
          title,
          autoRecord,
          installments: approval.breakdown.map((row) => ({
            index: row.index,
            principal: row.principal,
            interest: row.interest,
            tax: row.tax,
          })),
        });
        notifySchedulesChanged();
        setSheetOpen(false);
        return;
      }
      const seriesId = crypto.randomUUID();
      if (approval.breakdown.length !== approval.dueDates.length) {
        throw new Error("EMI breakdown is missing an instalment date");
      }
      if (
        approval.breakdown.some(
          (row) => row.principal === 0 && row.interest === 0 && row.tax === 0,
        )
      ) {
        throw new Error("Every EMI instalment must have a positive amount");
      }
      const firstRow = approval.breakdown[0];
      const firstDueAt = approval.dueDates[0];
      if (!firstRow || !firstDueAt) {
        throw new Error("EMI breakdown is missing an instalment date");
      }
      if (!approval.calculation) {
        throw new Error("EMI calculation details are missing");
      }
      const firstSplits: Split[] = [
        ...(firstRow.principal > 0
          ? [
              {
                id: crypto.randomUUID(),
                type: "transfer" as const,
                amount: firstRow.principal,
                fromAccountId: approval.principalAccountId,
                toAccountId: approval.loanAccountId,
                note: "Principal",
              },
            ]
          : []),
        ...(firstRow.interest > 0
          ? [
              {
                id: crypto.randomUUID(),
                type: "expense" as const,
                amount: firstRow.interest,
                accountId: approval.principalAccountId,
                categoryId: SEED_IDS.interest,
                note: "Interest",
              },
            ]
          : []),
        ...(firstRow.tax > 0
          ? [
              {
                id: crypto.randomUUID(),
                type: "expense" as const,
                amount: firstRow.tax,
                accountId: approval.principalAccountId,
                categoryId: SEED_IDS.tax,
                note: "Tax",
              },
            ]
          : []),
      ];
      await scheduleRepository.create({
        scheduleType: "emi",
        template: {
          title,
          occurredAt: firstDueAt,
          currency: "INR",
          splits: firstSplits,
          labelIds: [],
          status: "cleared",
          note: "",
        },
        recurrence: { type: "every", n: 1, unit: "month" },
        startAt: firstDueAt,
        maxEntries: approval.breakdown.length,
        autoRecord,
        status: "active",
        seriesId,
        emi: {
          principalAccountId: approval.principalAccountId,
          loanAccountId: approval.loanAccountId,
          interestCategoryId: SEED_IDS.interest,
          taxCategoryId: SEED_IDS.tax,
          calculation: approval.calculation,
          installments: approval.breakdown.map((row, index) => {
            const dueAt = approval.dueDates[index];
            if (!dueAt) {
              throw new Error("EMI breakdown is missing an instalment date");
            }
            return {
              index,
              dueAt,
              principal: row.principal,
              interest: row.interest,
              tax: row.tax,
            };
          }),
        },
      });
      notifySchedulesChanged();
      setSheetOpen(false);
    } catch (caught) {
      const message =
        caught instanceof Error
          ? caught.message
          : "Unable to create EMI series";
      setSaveError(message);
      throw caught;
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!deleting) return;
    try {
      await scheduleRepository.softDelete(deleting.id);
      notifySchedulesChanged();
      setDeleting(undefined);
      setSheetOpen(false);
    } catch (caught) {
      setActionError(
        caught instanceof Error ? caught.message : "Unable to delete schedule",
      );
    }
  }

  async function recordOccurrence(
    schedule: ScheduledTransaction,
    occurrenceAt: string,
  ): Promise<void> {
    setActionError("");
    try {
      await recordScheduleOccurrence(db, schedule.id, occurrenceAt);
      notifySchedulesChanged();
    } catch (caught) {
      setActionError(
        caught instanceof Error
          ? caught.message
          : "Unable to record occurrence",
      );
    }
  }

  async function skipOccurrence(
    schedule: ScheduledTransaction,
    occurrenceAt: string,
  ): Promise<void> {
    setActionError("");
    try {
      await skipScheduleOccurrence(db, schedule.id, occurrenceAt);
      notifySchedulesChanged();
    } catch (caught) {
      setActionError(
        caught instanceof Error ? caught.message : "Unable to skip occurrence",
      );
    }
  }

  function syntheticEditingTransaction(): Transaction | undefined {
    if (!recordEditing) return undefined;
    const now = toUtcIso(new Date());
    const template = scheduleTemplateForOccurrence(
      recordEditing.schedule,
      recordEditing.occurrenceAt,
    );
    return {
      id: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
      deleted: false,
      title: template.title,
      occurredAt: recordEditing.occurrenceAt,
      currency: "INR",
      splits: template.splits,
      labelIds: template.labelIds,
      status: template.status,
      note: template.note,
      scheduleId: recordEditing.schedule.id,
      occurrenceAt: recordEditing.occurrenceAt,
    };
  }

  async function saveEditedOccurrence(transaction: Transaction): Promise<void> {
    if (!recordEditing) return;
    await recordScheduleOccurrence(
      db,
      recordEditing.schedule.id,
      recordEditing.occurrenceAt,
      {
        title: transaction.title,
        occurredAt: transaction.occurredAt,
        currency: "INR",
        splits: transaction.splits,
        labelIds: transaction.labelIds,
        status: transaction.status,
        note: transaction.note,
      },
    );
    notifySchedulesChanged();
    setRecordEditing(undefined);
  }

  async function exportReminders(
    schedule: ScheduledTransaction,
  ): Promise<void> {
    setActionError("");
    try {
      const calendar = buildIcsCalendar([schedule], {
        dtstamp: toUtcIso(new Date()),
        leadMinutes,
        appUrl: window.location.href,
      });
      const safeTitle = schedule.template.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      const result = await deliverIcsFile(
        calendar,
        `localedger-${safeTitle || schedule.id}.ics`,
      );
      setDelivery({ scheduleId: schedule.id, result });
    } catch (caught) {
      setActionError(
        caught instanceof Error
          ? caught.message
          : "Could not export reminders.",
      );
    }
  }

  const monthEndLimitation = schedules.some(
    (schedule) =>
      schedule.recurrence.type === "every" &&
      schedule.recurrence.unit === "month" &&
      new Date(schedule.startAt).getDate() >= 29,
  );

  return (
    <section className="mx-auto max-w-4xl space-y-4">
      {saveError ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {saveError}
        </p>
      ) : null}
      {actionError ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {actionError}
        </p>
      ) : null}
      {data?.error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {data.error}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Scheduled transactions</h2>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            Plan upcoming entries and EMI series.
          </p>
        </div>
        <Button onClick={openCreate}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          Add
        </Button>
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => setView("active")}
          className="min-h-11 rounded-lg px-4 text-sm font-medium"
        >
          Active
        </button>
        <button
          type="button"
          onClick={() => setView("trash")}
          className="min-h-11 rounded-lg px-4 text-sm font-medium"
        >
          Trash ({trashedSchedules.length})
        </button>
      </div>

      {monthEndLimitation ? (
        <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          Month-end starts on day 29-31 have limitations in some calendar apps.
        </p>
      ) : null}

      {view === "active" ? (
        <>
          <ScheduleFilters filters={filters} onChange={setFilters} />
          <ScheduleList
            schedules={schedules}
            occurrences={occurrences}
            filters={filters}
            onEdit={openEdit}
            onPause={(schedule) =>
              void pauseSchedule(db, schedule.id)
                .then(() => notifySchedulesChanged())
                .catch((caught) =>
                  setActionError(
                    caught instanceof Error
                      ? caught.message
                      : "Unable to pause",
                  ),
                )
            }
            onResume={(schedule) =>
              void resumeSchedule(db, schedule.id)
                .then(() => notifySchedulesChanged())
                .catch((caught) =>
                  setActionError(
                    caught instanceof Error
                      ? caught.message
                      : "Unable to resume",
                  ),
                )
            }
            onEnd={(schedule) =>
              void endSchedule(db, schedule.id)
                .then(() => notifySchedulesChanged())
                .catch((caught) =>
                  setActionError(
                    caught instanceof Error ? caught.message : "Unable to end",
                  ),
                )
            }
            onRecord={(schedule, occurrenceAt) =>
              void recordOccurrence(schedule, occurrenceAt)
            }
            onEditRecord={(schedule, occurrenceAt) =>
              setRecordEditing({ schedule, occurrenceAt })
            }
            onSkip={(schedule, occurrenceAt) =>
              void skipOccurrence(schedule, occurrenceAt)
            }
            onExport={(schedule) => void exportReminders(schedule)}
            delivery={delivery}
          />
        </>
      ) : (
        <ul className="space-y-2">
          {trashedSchedules.map((schedule) => (
            <li
              key={schedule.id}
              className="flex items-center justify-between rounded-lg border p-4"
            >
              <span>{schedule.template.title}</span>
              <Button
                variant="secondary"
                onClick={() => {
                  void scheduleRepository
                    .restore(schedule.id)
                    .then(() => {
                      notifySchedulesChanged();
                    })
                    .catch((caught) => {
                      setActionError(
                        caught instanceof Error
                          ? caught.message
                          : "Unable to restore schedule",
                      );
                    });
                }}
              >
                Restore
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Sheet
        open={sheetOpen}
        title={editing ? "Edit schedule" : "New schedule"}
        onClose={() => setSheetOpen(false)}
      >
        {saveError ? (
          <p role="alert" className="mb-4 text-sm text-red-700">
            {saveError}
          </p>
        ) : null}
        <ScheduleForm
          key={`${editing?.id ?? "new-schedule"}:${formSession}`}
          editing={editing}
          handledOccurrences={
            editing
              ? occurrences
                  .filter((occurrence) => occurrence.scheduleId === editing.id)
                  .map(({ occurrenceAt, outcome }) => ({
                    occurrenceAt,
                    outcome,
                  }))
              : []
          }
          accounts={accounts}
          categories={categories}
          categoryGroups={categoryGroups}
          payees={payees}
          payeeGroups={payeeGroups}
          labels={labels}
          onSubmit={saveSchedule}
          onEmiSubmit={createEmiSeries}
          onDelete={(schedule) => setDeleting(schedule)}
        />
      </Sheet>

      <Sheet
        open={Boolean(recordEditing)}
        title="Edit and record occurrence"
        onClose={() => setRecordEditing(undefined)}
      >
        {recordEditing ? (
          <TransactionForm
            editing={syntheticEditingTransaction()}
            accounts={accounts}
            categories={categories}
            categoryGroups={categoryGroups}
            payees={payees}
            payeeGroups={payeeGroups}
            labels={labels}
            onSubmit={saveEditedOccurrence}
            onDelete={() => undefined}
          />
        ) : null}
      </Sheet>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete schedule?"
        description="This moves the schedule to trash. Its occurrence history remains recoverable."
        confirmLabel="Delete schedule"
        onCancel={() => setDeleting(undefined)}
        onConfirm={() => void confirmDelete()}
      />
    </section>
  );
}
