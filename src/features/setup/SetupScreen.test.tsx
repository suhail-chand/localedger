import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { SetupScreen } from "./SetupScreen";

function renderSetup(onCompleteLocal = vi.fn(() => Promise.resolve())) {
  render(
    <MemoryRouter>
      <SetupScreen onCompleteLocal={onCompleteLocal} />
    </MemoryRouter>,
  );
  return onCompleteLocal;
}

describe("SetupScreen", () => {
  it("preselects Local Data", () => {
    renderSetup();

    expect(screen.getByRole("radio", { name: /Local Data/ })).toBeChecked();
  });

  it("completes local setup when Continue is pressed", async () => {
    const user = userEvent.setup();
    const onCompleteLocal = renderSetup();

    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(onCompleteLocal).toHaveBeenCalledOnce();
  });

  it("enables Continue when Drive is selected", async () => {
    const user = userEvent.setup();
    renderSetup();

    await user.click(screen.getByRole("radio", { name: /Google Drive Sync/ }));

    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  it("keeps a visible error when setup cannot be completed", async () => {
    const user = userEvent.setup();
    renderSetup(
      vi.fn(() => Promise.reject(new Error("IndexedDB unavailable"))),
    );

    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not complete setup: IndexedDB unavailable",
    );
  });

  it("uses 44px controls and native radio keyboard semantics", () => {
    renderSetup();

    expect(screen.getByRole("radio", { name: /Local Data/ }).tagName).toBe(
      "INPUT",
    );
    expect(screen.getByRole("button", { name: "Continue" })).toHaveClass(
      "min-h-11",
    );
  });
});
