import { format } from "date-fns";
import { useMemo, useState } from "react";

import { Button } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  calculateEmi,
  validateEditableEmiBreakdown,
  type EmiInstalment,
} from "@/domain/emi";
import {
  formatInr,
  paiseToRupeesString,
  rupeesToPaise,
  sumPaise,
} from "@/domain/money";
import { occurrences } from "@/domain/recurrence";
import type {
  Account,
  OccurrenceRecord,
  Paise,
} from "@/domain/types";

export type EmiReviewCalculation = {
  annualInterestRateBps: number;
  taxRateBps: number;
  interestType: "flat" | "reducing";
};

export type EmiReviewEditing = {
  principalAccountId: string;
  loanAccountId: string;
  interestCategoryId: string;
  taxCategoryId: string;
  calculation?: EmiReviewCalculation;
  installments: Array<{
    index: number;
    dueAt: string;
    principal: Paise;
    interest: Paise;
    tax: Paise;
  }>;
};

type EmiReviewProps = {
  accounts: Account[];
  startAt?: string;
  autoRecord?: boolean;
  onAutoRecordChange?: (checked: boolean) => void;
  editing?: EmiReviewEditing;
  handledOccurrences?: Pick<
    OccurrenceRecord,
    "occurrenceAt" | "outcome"
  >[];
  onApprove: (values: {
    principalAccountId: string;
    loanAccountId: string;
    breakdown: EmiInstalment[];
    dueDates: string[];
    calculation?: EmiReviewCalculation;
  }) => Promise<void>;
};

function formatRateBps(rateBps: number | undefined): string {
  if (rateBps === undefined) return "Not recorded";
  return `${Math.floor(rateBps / 100)}.${String(rateBps % 100).padStart(2, "0")}`;
}

export function EmiReview({
  accounts,
  startAt,
  autoRecord,
  onAutoRecordChange,
  editing,
  handledOccurrences = [],
  onApprove,
}: EmiReviewProps) {
  const [principal, setPrincipal] = useState("");
  const [annualRate, setAnnualRate] = useState("0");
  const [taxRate, setTaxRate] = useState("0");
  const [tenure, setTenure] = useState("12");
  const [interestType, setInterestType] = useState<"flat" | "reducing">(
    "reducing",
  );
  const [principalAccountId, setPrincipalAccountId] = useState(
    editing?.principalAccountId ?? "",
  );
  const [loanAccountId, setLoanAccountId] = useState(
    editing?.loanAccountId ?? "",
  );
  const [breakdown, setBreakdown] = useState<EmiInstalment[]>(() =>
    editing
      ? editing.installments.map((row) => ({
          ...row,
          total: sumPaise([row.principal, row.interest, row.tax]),
        }))
      : [],
  );
  const [amountDrafts, setAmountDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [confirmMismatch, setConfirmMismatch] = useState(false);

  const plan = useMemo(() => {
    if (editing) return null;
    try {
      const principalPaise = rupeesToPaise(principal || "0");
      const tenureNumber = Number(tenure);
      if (
        principalPaise <= 0 ||
        !Number.isInteger(tenureNumber) ||
        tenureNumber < 1
      ) {
        return null;
      }
      return calculateEmi({
        principal: principalPaise,
        annualInterestRateBps: Math.round(Number(annualRate) * 100),
        taxRateBps: Math.round(Number(taxRate) * 100),
        tenure: tenureNumber,
        interestType,
      });
    } catch {
      return null;
    }
  }, [editing, principal, annualRate, taxRate, tenure, interestType]);
  const dueDates = useMemo(() => {
    if (editing) return editing.installments.map((row) => row.dueAt);
    if (!startAt || !plan) return [];
    return occurrences({
      recurrence: { type: "every", n: 1, unit: "month" },
      startAt,
      maxEntries: plan.instalments.length,
    });
  }, [editing, plan, startAt]);

  const handledByDate = new Map(
    handledOccurrences.map((occurrence) => [
      occurrence.occurrenceAt,
      occurrence.outcome,
    ]),
  );

  function amountDraftKey(index: number, field: string): string {
    return `${index}:${field}`;
  }

  function getCurrentBreakdown(): EmiInstalment[] {
    return breakdown.map((row, index) => {
      const principalDraft = amountDrafts[amountDraftKey(index, "principal")];
      const interestDraft = amountDrafts[amountDraftKey(index, "interest")];
      const taxDraft = amountDrafts[amountDraftKey(index, "tax")];
      const principal =
        principalDraft === undefined
          ? row.principal
          : rupeesToPaise(principalDraft);
      const interest =
        interestDraft === undefined
          ? row.interest
          : rupeesToPaise(interestDraft);
      const tax =
        taxDraft === undefined ? row.tax : rupeesToPaise(taxDraft);
      return {
        ...row,
        principal,
        interest,
        tax,
        total: sumPaise([principal, interest, tax]),
      };
    });
  }

  function loadBreakdown(): void {
    setError("");
    setAmountDrafts({});
    if (!plan || dueDates.length !== plan.instalments.length) {
      setError(
        "Enter a valid start date, principal, interest rate, tax rate and tenure.",
      );
      return;
    }
    setBreakdown(plan.instalments.map((row) => ({ ...row })));
  }

  function updateRow(
    index: number,
    field: "principal" | "interest" | "tax",
    value: string,
  ): void {
    setAmountDrafts((current) => ({
      ...current,
      [amountDraftKey(index, field)]: value,
    }));
    let paise: ReturnType<typeof rupeesToPaise>;
    try {
      paise = rupeesToPaise(value);
    } catch {
      return;
    }
    if (paise < 0) {
      setError("Instalment amounts must be non-negative.");
      return;
    }
    const row = breakdown[index];
    if (!row) return;
    let total: EmiInstalment["total"];
    try {
      total = sumPaise([
        field === "principal" ? paise : row.principal,
        field === "interest" ? paise : row.interest,
        field === "tax" ? paise : row.tax,
      ]);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Instalment total exceeds the supported amount.",
      );
      return;
    }
    setError("");
    setBreakdown((current) =>
      current.map((row, rowIndex) =>
        rowIndex === index
          ? { ...row, [field]: paise, total }
          : row,
      ),
    );
  }

  async function approve(): Promise<void> {
    setError("");
    let currentBreakdown: EmiInstalment[];
    try {
      currentBreakdown = getCurrentBreakdown();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Enter valid instalment amounts.",
      );
      return;
    }
    if (editing) {
      const invalid = currentBreakdown.some(
        (row) =>
          !Number.isSafeInteger(row.principal) ||
          !Number.isSafeInteger(row.interest) ||
          !Number.isSafeInteger(row.tax) ||
          row.principal < 0 ||
          row.interest < 0 ||
          row.tax < 0,
      );
      if (invalid) {
        setError("Instalment amounts must be valid non-negative amounts.");
        return;
      }
      const originalPrincipal = sumPaise(
        editing.installments.map((row) => row.principal),
      );
      const updatedPrincipal = sumPaise(
        currentBreakdown.map((row) => row.principal),
      );
      if (updatedPrincipal !== originalPrincipal) {
        setError(
          "Future principal amounts must preserve the schedule's total principal.",
        );
        return;
      }
      try {
        await onApprove({
          principalAccountId: editing.principalAccountId,
          loanAccountId: editing.loanAccountId,
          breakdown: currentBreakdown,
          dueDates,
          calculation: editing.calculation,
        });
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : "Unable to update EMI schedule",
        );
      }
      return;
    }
    if (
      !plan ||
      !principalAccountId ||
      !loanAccountId ||
      principalAccountId === loanAccountId ||
      dueDates.length !== breakdown.length
    ) {
      setError("Select two different accounts and calculate a breakdown.");
      return;
    }
    const validation = validateEditableEmiBreakdown(
      currentBreakdown,
      {
        principal: rupeesToPaise(principal),
        annualInterestRateBps: Math.round(Number(annualRate) * 100),
        taxRateBps: Math.round(Number(taxRate) * 100),
        tenure: Number(tenure),
        interestType,
      },
      plan,
    );
    if (!validation.valid) {
      setConfirmMismatch(true);
      return;
    }
    try {
      await onApprove({
        principalAccountId,
        loanAccountId,
        breakdown: currentBreakdown,
        dueDates,
        calculation: {
          annualInterestRateBps: Math.round(Number(annualRate) * 100),
          taxRateBps: Math.round(Number(taxRate) * 100),
          interestType,
        },
      });
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to create EMI series",
      );
    }
  }

  async function approveMismatch(): Promise<void> {
    setConfirmMismatch(false);
    try {
      const currentBreakdown = getCurrentBreakdown();
      await onApprove({
        principalAccountId,
        loanAccountId,
        breakdown: currentBreakdown,
        dueDates,
        calculation: {
          annualInterestRateBps: Math.round(Number(annualRate) * 100),
          taxRateBps: Math.round(Number(taxRate) * 100),
          interestType,
        },
      });
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to create EMI series",
      );
    }
  }

  const totals = {
    principal: sumPaise(breakdown.map((row) => row.principal)),
    interest: sumPaise(breakdown.map((row) => row.interest)),
    tax: sumPaise(breakdown.map((row) => row.tax)),
    payment: sumPaise(breakdown.map((row) => row.total)),
  };
  return (
    <div className="space-y-4">
      {error ? (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      ) : null}
      {editing ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">
            Principal (INR)
            <input
              value={paiseToRupeesString(
                sumPaise(editing.installments.map((row) => row.principal)),
              )}
              disabled
              className="mt-1 min-h-11 w-full rounded-lg border px-3 disabled:bg-gray-100 dark:border-gray-700 dark:bg-gray-950 dark:disabled:bg-gray-800"
            />
          </label>
          <label className="text-sm">
            Annual interest (%)
            <input
              value={formatRateBps(
                editing.calculation?.annualInterestRateBps,
              )}
              disabled
              className="mt-1 min-h-11 w-full rounded-lg border px-3 disabled:bg-gray-100 dark:border-gray-700 dark:bg-gray-950 dark:disabled:bg-gray-800"
            />
          </label>
          <label className="text-sm">
            Tax on interest (%)
            <input
              value={formatRateBps(editing.calculation?.taxRateBps)}
              disabled
              className="mt-1 min-h-11 w-full rounded-lg border px-3 disabled:bg-gray-100 dark:border-gray-700 dark:bg-gray-950 dark:disabled:bg-gray-800"
            />
          </label>
          <label className="text-sm">
            Tenure (instalments)
            <input
              type="number"
              value={editing.installments.length}
              disabled
              className="mt-1 min-h-11 w-full rounded-lg border px-3 disabled:bg-gray-100 dark:border-gray-700 dark:bg-gray-950 dark:disabled:bg-gray-800"
            />
          </label>
          <label className="text-sm">
            Interest type
            <select
              value={editing.calculation?.interestType ?? "missing"}
              disabled
              className="mt-1 min-h-11 w-full rounded-lg border px-3 disabled:bg-gray-100 dark:border-gray-700 dark:bg-gray-950 dark:disabled:bg-gray-800"
            >
              <option value="missing">Not recorded</option>
              <option value="reducing">Reducing balance</option>
              <option value="flat">Fixed/flat</option>
            </select>
          </label>
          <AccountSelect
            label="Loan payment account"
            accounts={accounts.filter(
              (account) =>
                account.id !== editing.loanAccountId ||
                account.id === editing.principalAccountId,
            )}
            value={editing.principalAccountId}
            disabled
          />
          <AccountSelect
            label="Loan account"
            accounts={accounts.filter(
              (account) =>
                account.id !== editing.principalAccountId ||
                account.id === editing.loanAccountId,
            )}
            value={editing.loanAccountId}
            disabled
          />
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm">
              Principal (INR)
              <input
                inputMode="decimal"
                value={principal}
                onChange={(event) => setPrincipal(event.target.value)}
                className="mt-1 min-h-11 w-full rounded-lg border px-3 dark:border-gray-700 dark:bg-gray-950"
              />
            </label>
            <label className="text-sm">
              Annual interest (%)
              <input
                inputMode="decimal"
                value={annualRate}
                onChange={(event) => setAnnualRate(event.target.value)}
                className="mt-1 min-h-11 w-full rounded-lg border px-3 dark:border-gray-700 dark:bg-gray-950"
              />
            </label>
            <label className="text-sm">
              Tax on interest (%)
              <input
                inputMode="decimal"
                value={taxRate}
                onChange={(event) => setTaxRate(event.target.value)}
                className="mt-1 min-h-11 w-full rounded-lg border px-3 dark:border-gray-700 dark:bg-gray-950"
              />
            </label>
            <label className="text-sm">
              Tenure (instalments)
              <input
                type="number"
                min="1"
                value={tenure}
                onChange={(event) => setTenure(event.target.value)}
                className="mt-1 min-h-11 w-full rounded-lg border px-3 dark:border-gray-700 dark:bg-gray-950"
              />
            </label>
            <label className="text-sm">
              Interest type
              <select
                value={interestType}
                onChange={(event) =>
                  setInterestType(event.target.value as "flat" | "reducing")
                }
                className="mt-1 min-h-11 w-full rounded-lg border px-3 dark:border-gray-700 dark:bg-gray-950"
              >
                <option value="reducing">Reducing balance</option>
                <option value="flat">Fixed/flat</option>
              </select>
            </label>
            <AccountSelect
              label="Loan payment account"
              accounts={accounts.filter(
                (account) =>
                  account.id !== loanAccountId ||
                  account.id === principalAccountId,
              )}
              value={principalAccountId}
              onChange={setPrincipalAccountId}
            />
            <AccountSelect
              label="Loan account"
              accounts={accounts.filter(
                (account) =>
                  account.id !== principalAccountId ||
                  account.id === loanAccountId,
              )}
              value={loanAccountId}
              onChange={setLoanAccountId}
            />
          </div>
          <Button variant="secondary" onClick={loadBreakdown}>
            Calculate breakdown
          </Button>
        </>
      )}
      {onAutoRecordChange ? (
        <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={autoRecord ?? false}
            onChange={(event) => onAutoRecordChange(event.target.checked)}
          />
          Automatically record at due time
        </label>
      ) : null}
      {breakdown.length > 0 ? (
        <div className="space-y-3">
          {breakdown.map((row, index) => {
            const dueAt = dueDates[index];
            const lockedOutcome = dueAt ? handledByDate.get(dueAt) : undefined;
            return (
              <fieldset
                key={row.index}
                className="grid gap-3 rounded-lg border p-3 text-sm dark:border-gray-700 sm:grid-cols-3"
              >
                <legend>Instalment {index + 1}</legend>
                <p className="sm:col-span-3">
                  Date:{" "}
                  {dueAt ? format(new Date(dueAt), "PPP") : "Not available"}
                </p>
                {lockedOutcome ? (
                  <p className="sm:col-span-3 font-medium text-gray-600 dark:text-gray-300">
                    {lockedOutcome === "recorded" ? "Recorded" : "Skipped"} —
                    locked
                  </p>
                ) : null}
                {(["principal", "interest", "tax"] as const).map((field) => (
                  <label key={field}>
                    {field[0]?.toUpperCase()}
                    {field.slice(1)}
                    <input
                      inputMode="decimal"
                      min="0"
                      disabled={Boolean(lockedOutcome)}
                      value={
                        amountDrafts[amountDraftKey(index, field)] ??
                        paiseToRupeesString(row[field])
                      }
                      onChange={(event) =>
                        updateRow(index, field, event.target.value)
                      }
                      className="mt-1 min-h-11 w-full rounded-lg border px-2 disabled:bg-gray-100 dark:border-gray-700 dark:bg-gray-950 dark:disabled:bg-gray-800"
                    />
                  </label>
                ))}
                <p className="font-medium sm:col-span-3">
                  Entry total: {formatInr(row.total, "none")}
                </p>
              </fieldset>
            );
          })}
          <dl className="grid gap-2 rounded-lg border p-3 text-sm dark:border-gray-700 sm:grid-cols-2">
            <div className="flex justify-between gap-2">
              <dt>Total principal</dt>
              <dd>{formatInr(totals.principal, "none")}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Total interest</dt>
              <dd>{formatInr(totals.interest, "none")}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Total tax</dt>
              <dd>{formatInr(totals.tax, "none")}</dd>
            </div>
            <div className="flex justify-between gap-2 font-semibold">
              <dt>Total payable</dt>
              <dd>{formatInr(totals.payment, "none")}</dd>
            </div>
          </dl>
          <Button onClick={() => void approve()} className="w-full">
            {editing ? "Save EMI changes" : "Approve EMI series"}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirmMismatch}
        title="Principal breakdown changed"
        description="The edited instalments no longer reconcile to the calculated principal. Do you want to approve it anyway?"
        confirmLabel="Approve anyway"
        onCancel={() => setConfirmMismatch(false)}
        onConfirm={() => void approveMismatch()}
      />
    </div>
  );
}

function AccountSelect({
  label,
  accounts,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  accounts: Account[];
  value: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
}) {
  const grouped = new Map<string, Account[]>();
  for (const account of accounts.filter((item) => !item.deleted)) {
    const group = account.type
      .split("_")
      .map((word) => `${word[0]?.toLocaleUpperCase()}${word.slice(1)}`)
      .join(" ");
    grouped.set(group, [...(grouped.get(group) ?? []), account]);
  }

  return (
    <label className="text-sm">
      {label}
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange?.(event.target.value)}
        className="mt-1 min-h-11 w-full rounded-lg border px-3 disabled:bg-gray-100 dark:border-gray-700 dark:bg-gray-950 dark:disabled:bg-gray-800"
      >
        <option value="">Select account</option>
        {Array.from(grouped, ([group, accountsInGroup]) => (
          <optgroup key={group} label={group}>
            {accountsInGroup.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}
