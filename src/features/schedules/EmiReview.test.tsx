import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { toPaise } from "@/domain/money";
import type { Account } from "@/domain/types";
import { EmiReview } from "./EmiReview";

const accounts: Account[] = [
  {
    id: "10000000-0000-4000-8000-000000000001",
    createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z",
    deleted: false,
    name: "Everyday",
    type: "savings",
    openingDate: "2026-11-27T00:00:00.000Z",
    startingBalance: toPaise(0),
    currency: "INR",
    note: "",
    hideFromTransactions: false,
    hideFromReports: false,
  },
  {
    id: "10000000-0000-4000-8000-000000000002",
    createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z",
    deleted: false,
    name: "Home loan",
    type: "loan",
    openingDate: "2026-11-27T00:00:00.000Z",
    startingBalance: toPaise(0),
    currency: "INR",
    note: "",
    hideFromTransactions: false,
    hideFromReports: false,
  },
];

describe("EmiReview", () => {
  it("requires both accounts and calculates a breakdown", async () => {
    const user = userEvent.setup();
    render(
      <EmiReview
        accounts={[]}
        startAt="2026-11-27T10:00:00.000Z"
        onApprove={vi.fn()}
      />,
    );

    await user.type(screen.getByLabelText("Principal (INR)"), "10000");
    await user.click(
      screen.getByRole("button", { name: "Calculate breakdown" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Approve EMI series" }),
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Select two different accounts",
    );
  });

  it("groups account options and shows dated entry and aggregate totals", async () => {
    const user = userEvent.setup();
    render(
      <EmiReview
        accounts={accounts}
        startAt="2026-11-27T10:00:00.000Z"
        onApprove={vi.fn()}
      />,
    );

    expect(
      screen
        .getAllByRole("option", { name: "Everyday" })[0]
        ?.closest("optgroup"),
    ).toHaveAttribute("label", "Savings");
    expect(
      screen
        .getAllByRole("option", { name: "Home loan" })[0]
        ?.closest("optgroup"),
    ).toHaveAttribute("label", "Loan");
    await user.type(screen.getByLabelText("Principal (INR)"), "1000");
    await user.clear(screen.getByLabelText("Tenure (instalments)"));
    await user.type(screen.getByLabelText("Tenure (instalments)"), "2");
    await user.click(
      screen.getByRole("button", { name: "Calculate breakdown" }),
    );

    expect(screen.getAllByText(/Date:/)).toHaveLength(2);
    expect(screen.getAllByText(/Entry total:/)).toHaveLength(2);
    expect(screen.getByText("Total principal")).toBeInTheDocument();
    expect(screen.getByText("Total interest")).toBeInTheDocument();
    expect(screen.getByText("Total tax")).toBeInTheDocument();
    expect(screen.getByText("Total payable")).toBeInTheDocument();
  });

  it("prefills an EMI series and locks recorded instalments", async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn();
    render(
      <EmiReview
        accounts={accounts}
        startAt="2026-11-27T10:00:00.000Z"
        editing={{
          principalAccountId: "10000000-0000-4000-8000-000000000001",
          loanAccountId: "10000000-0000-4000-8000-000000000002",
          interestCategoryId: "20000000-0000-4000-8000-000000000002",
          taxCategoryId: "20000000-0000-4000-8000-000000000003",
          calculation: {
            annualInterestRateBps: 1_234,
            taxRateBps: 1_800,
            interestType: "reducing",
          },
          installments: [
            {
              index: 0,
              dueAt: "2026-11-27T10:00:00.000Z",
              principal: toPaise(500),
              interest: toPaise(50),
              tax: toPaise(0),
            },
            {
              index: 1,
              dueAt: "2026-12-27T10:00:00.000Z",
              principal: toPaise(550),
              interest: toPaise(45),
              tax: toPaise(10),
            },
          ],
        }}
        handledOccurrences={[
          {
            occurrenceAt: "2026-11-27T10:00:00.000Z",
            outcome: "recorded",
          },
        ]}
        onApprove={onApprove}
      />,
    );

    const recorded = screen.getByRole("group", { name: "Instalment 1" });
    const future = screen.getByRole("group", { name: "Instalment 2" });
    expect(within(recorded).getByLabelText("Principal")).toHaveValue("5.00");
    expect(within(recorded).getByLabelText("Principal")).toBeDisabled();
    expect(within(recorded).getByLabelText("Interest")).toBeDisabled();
    expect(within(future).getByLabelText("Principal")).toHaveValue("5.50");
    expect(within(future).getByLabelText("Interest")).toHaveValue("0.45");
    expect(screen.getByLabelText("Principal (INR)")).toHaveValue("10.50");
    expect(screen.getByLabelText("Principal (INR)")).toBeDisabled();
    expect(screen.getByLabelText("Annual interest (%)")).toHaveValue("12.34");
    expect(screen.getByLabelText("Annual interest (%)")).toBeDisabled();
    expect(screen.getByLabelText("Tax on interest (%)")).toHaveValue("18.00");
    expect(screen.getByLabelText("Tax on interest (%)")).toBeDisabled();
    expect(screen.getByLabelText("Interest type")).toHaveValue("reducing");
    expect(screen.getByLabelText("Interest type")).toBeDisabled();
    expect(screen.getByLabelText("Tenure (instalments)")).toHaveValue(2);
    expect(screen.getByLabelText("Loan payment account")).toBeDisabled();
    expect(screen.getByLabelText("Loan account")).toBeDisabled();
    expect(screen.getByLabelText("Tenure (instalments)")).toBeDisabled();
    expect(
      screen.queryByText(/Accounts, dates, and instalment count are fixed/),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save EMI changes" }));
    expect(onApprove).toHaveBeenCalledWith(
      expect.objectContaining({
        principalAccountId: "10000000-0000-4000-8000-000000000001",
        loanAccountId: "10000000-0000-4000-8000-000000000002",
        breakdown: expect.arrayContaining([
          expect.objectContaining({
            index: 0,
            principal: toPaise(500),
            interest: toPaise(50),
          }),
          expect.objectContaining({
            index: 1,
            principal: toPaise(550),
            interest: toPaise(45),
          }),
        ]),
      }),
    );
  });

  it("does not infer missing calculation inputs for older EMI schedules", () => {
    render(
      <EmiReview
        accounts={accounts}
        editing={{
          principalAccountId: "10000000-0000-4000-8000-000000000001",
          loanAccountId: "10000000-0000-4000-8000-000000000002",
          interestCategoryId: "20000000-0000-4000-8000-000000000002",
          taxCategoryId: "20000000-0000-4000-8000-000000000003",
          installments: [
            {
              index: 0,
              dueAt: "2026-11-27T10:00:00.000Z",
              principal: toPaise(500),
              interest: toPaise(50),
              tax: toPaise(0),
            },
          ],
        }}
        onApprove={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Principal (INR)")).toHaveValue("5.00");
    expect(screen.getByLabelText("Annual interest (%)")).toHaveValue(
      "Not recorded",
    );
    expect(screen.getByLabelText("Tax on interest (%)")).toHaveValue(
      "Not recorded",
    );
    expect(screen.getByLabelText("Interest type")).toHaveValue("missing");
  });
});
