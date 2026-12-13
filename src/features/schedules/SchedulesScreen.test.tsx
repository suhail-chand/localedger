import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { createAccountRepository } from "@/data/repositories";
import { db, ensureDatabaseReady } from "@/data/db";
import { toPaise } from "@/domain/money";
import { SchedulesScreen } from "@/features/schedules/SchedulesScreen";

describe("SchedulesScreen", () => {
  beforeEach(async () => {
    await ensureDatabaseReady(db);
    await db.accounts.clear();
    await db.scheduledTransactions.clear();
    await db.transactions.clear();
    await db.occurrenceRecords.clear();
  });

  it("shows an empty state when there are no scheduled transactions", () => {
    render(<SchedulesScreen />);

    expect(screen.getByText("No scheduled transactions")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Export .ics" }),
    ).not.toBeInTheDocument();
  });

  it("creates one recurring schedule for an EMI series", async () => {
    const accounts = createAccountRepository(db);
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
      name: "Home loan",
      type: "loan",
      openingDate: "2026-01-01T00:00:00.000Z",
      startingBalance: toPaise(0),
      currency: "INR",
      note: "",
      hideFromTransactions: false,
      hideFromReports: false,
    });
    const user = userEvent.setup();
    render(<SchedulesScreen />);

    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("Title"), "Home loan");
    await user.selectOptions(
      screen.getByLabelText("Schedule type"),
      "emi",
    );
    await user.type(screen.getByLabelText("Principal (INR)"), "1000");
    await user.type(screen.getByLabelText("Annual interest (%)"), "12.34");
    await user.type(screen.getByLabelText("Tax on interest (%)"), "18");
    await user.selectOptions(
      screen.getByLabelText("Interest type"),
      "flat",
    );
    await user.clear(screen.getByLabelText("Tenure (instalments)"));
    await user.type(screen.getByLabelText("Tenure (instalments)"), "2");
    await user.selectOptions(
      screen.getByLabelText("Loan payment account"),
      paymentAccount.id,
    );
    await user.selectOptions(
      screen.getByLabelText("Loan account"),
      loanAccount.id,
    );
    await user.click(
      screen.getByRole("checkbox", {
        name: "Automatically record at due time",
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "Calculate breakdown" }),
    );
    const createAutoRecord = screen.getByRole("checkbox", {
      name: "Automatically record at due time",
    });
    const approveButton = screen.getByRole("button", {
      name: "Approve EMI series",
    });
    expect(
      createAutoRecord.compareDocumentPosition(approveButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(
      approveButton,
    );

    await waitFor(async () => {
      expect(await db.scheduledTransactions.count()).toBe(1);
    });
    const schedule = await db.scheduledTransactions.toCollection().first();
    expect(schedule).toMatchObject({
      scheduleType: "emi",
      recurrence: { type: "every", n: 1, unit: "month" },
      maxEntries: 2,
      autoRecord: true,
      emi: {
        principalAccountId: paymentAccount.id,
        loanAccountId: loanAccount.id,
        calculation: {
          annualInterestRateBps: 1_234,
          taxRateBps: 1_800,
          interestType: "flat",
        },
        installments: [{ index: 0 }, { index: 1 }],
      },
    });

    const scheduleTitle = await screen.findByText("Home loan");
    const editButton = scheduleTitle.closest("button");
    if (!editButton) throw new Error("Schedule row button was not rendered");
    await user.click(editButton);
    expect(screen.getByLabelText("Title")).toHaveValue("Home loan");
    expect(screen.getByLabelText("Start date and time")).toBeDisabled();
    expect(screen.getByLabelText("Schedule type")).toBeDisabled();
    const editAutoRecord = screen.getByRole("checkbox", {
      name: "Automatically record at due time",
    });
    const saveButton = screen.getByRole("button", { name: "Save EMI changes" });
    expect(editAutoRecord).toBeChecked();
    expect(
      editAutoRecord.compareDocumentPosition(saveButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByLabelText("Principal (INR)")).toBeDisabled();
    expect(screen.getByLabelText("Annual interest (%)")).toHaveValue("12.34");
    expect(screen.getByLabelText("Tax on interest (%)")).toHaveValue("18.00");
    expect(screen.getByLabelText("Interest type")).toHaveValue("flat");
    expect(screen.getByLabelText("Annual interest (%)")).toBeDisabled();
    expect(screen.getByLabelText("Loan payment account")).toBeDisabled();
    await user.clear(screen.getByLabelText("Title"));
    await user.type(screen.getByLabelText("Title"), "Updated home loan");
    const secondInstalment = screen.getByRole("group", {
      name: "Instalment 2",
    });
    const interestInput = within(secondInstalment).getByLabelText("Interest");
    expect(interestInput).toHaveValue("10.28");
    await user.clear(interestInput);
    await user.type(interestInput, "0.05");
    await user.click(
      screen.getByRole("button", { name: "Save EMI changes" }),
    );

    await waitFor(async () => {
      const updated = await db.scheduledTransactions.get(schedule?.id ?? "");
      expect(updated?.template.title).toBe("Updated home loan");
      expect(
        updated?.emi && "installments" in updated.emi
          ? updated.emi.installments[1]?.interest
          : undefined,
      ).toBe(5);
    });
  });
});
