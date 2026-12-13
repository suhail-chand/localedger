import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { ScheduledTransaction } from "@/domain/types";
import { ScheduleList } from "./ScheduleList";

function schedule(): ScheduledTransaction {
  const now = new Date("2026-11-27T10:00:00.000Z").toISOString();
  return {
    id: "10000000-0000-4000-8000-000000000001",
    createdAt: now,
    updatedAt: now,
    deleted: false,
    scheduleType: "recurring",
    template: {
      title: "Rent",
      occurredAt: now,
      currency: "INR",
      splits: [],
      labelIds: [],
      status: "cleared",
      note: "",
    },
    recurrence: { type: "every", n: 1, unit: "month" },
    startAt: "2026-11-01T10:00:00.000Z",
    autoRecord: false,
    status: "active",
  };
}

describe("ScheduleList", () => {
  it("shows overdue and occurrence actions", () => {
    render(
      <ScheduleList
        schedules={[schedule()]}
        occurrences={[]}
        filters={{ sort: "next_due" }}
        now={new Date("2026-11-27T10:00:00.000Z")}
        onEdit={vi.fn()}
        onPause={vi.fn()}
        onResume={vi.fn()}
        onEnd={vi.fn()}
        onRecord={vi.fn()}
        onEditRecord={vi.fn()}
        onSkip={vi.fn()}
        onExport={vi.fn()}
      />,
    );

    expect(screen.getByText("Rent")).toBeInTheDocument();
    expect(screen.getByText("Overdue")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Record due" }),
    ).toBeInTheDocument();
  });

  it("exports the individual schedule from its row", async () => {
    const user = userEvent.setup();
    const current = schedule();
    const onExport = vi.fn();
    render(
      <ScheduleList
        schedules={[current]}
        occurrences={[]}
        filters={{ sort: "next_due" }}
        now={new Date("2026-10-01T10:00:00.000Z")}
        onEdit={vi.fn()}
        onPause={vi.fn()}
        onResume={vi.fn()}
        onEnd={vi.fn()}
        onRecord={vi.fn()}
        onEditRecord={vi.fn()}
        onSkip={vi.fn()}
        onExport={onExport}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "Export .ics for Rent" }),
    );
    expect(onExport).toHaveBeenCalledWith(current);
  });

  it("offers Resume for paused schedules", async () => {
    const user = userEvent.setup();
    const current = { ...schedule(), status: "paused" as const };
    const onResume = vi.fn();
    render(
      <ScheduleList
        schedules={[current]}
        occurrences={[]}
        filters={{ sort: "next_due" }}
        now={new Date("2026-10-01T10:00:00.000Z")}
        onEdit={vi.fn()}
        onPause={vi.fn()}
        onResume={onResume}
        onEnd={vi.fn()}
        onRecord={vi.fn()}
        onEditRecord={vi.fn()}
        onSkip={vi.fn()}
        onExport={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Resume" }));
    expect(onResume).toHaveBeenCalledWith(current);
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });
});
