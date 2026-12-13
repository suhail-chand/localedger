import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ScheduleForm } from "./ScheduleForm";

describe("ScheduleForm", () => {
  it("renders a title and schedule type control", () => {
    render(
      <ScheduleForm
        accounts={[]}
        categoryGroups={[]}
        categories={[]}
        payeeGroups={[]}
        payees={[]}
        labels={[]}
        onSubmit={vi.fn()}
        onEmiSubmit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    expect(screen.getByText("Title")).toBeInTheDocument();
    expect(screen.getByText("Schedule type")).toBeInTheDocument();
  });

  it("shows entry count only for recurring schedules", async () => {
    const user = userEvent.setup();
    render(
      <ScheduleForm
        accounts={[]}
        categoryGroups={[]}
        categories={[]}
        payeeGroups={[]}
        payees={[]}
        labels={[]}
        onSubmit={vi.fn()}
        onEmiSubmit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Number of entries")).toBeInTheDocument();
    await user.selectOptions(
      screen.getByLabelText("Schedule type"),
      "one_time",
    );
    expect(
      screen.queryByLabelText("Number of entries"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("End date and time"),
    ).not.toBeInTheDocument();
  });
});
