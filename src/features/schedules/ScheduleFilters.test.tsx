import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ScheduleFilters } from "./ScheduleFilters";

describe("ScheduleFilters", () => {
  it("updates search and clears filters", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ScheduleFilters filters={{ sort: "next_due" }} onChange={onChange} />,
    );

    await user.type(screen.getByRole("searchbox"), "rent");
    expect(onChange).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onChange).toHaveBeenLastCalledWith({ sort: "next_due" });
  });

  it("supports multi-select recurrence and status filters", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ScheduleFilters filters={{ sort: "next_due" }} onChange={onChange} />,
    );

    await user.click(screen.getByRole("button", { name: "Recurrence filter" }));
    await user.click(screen.getByRole("checkbox", { name: "One-time" }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ scheduleTypes: ["one_time"] }),
    );

    await user.click(screen.getByRole("button", { name: "Status filter" }));
    await user.click(screen.getByRole("checkbox", { name: "Active" }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ statuses: ["active"] }),
    );
  });
});
