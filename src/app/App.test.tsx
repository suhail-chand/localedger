import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { db, ensureDatabaseReady } from "@/data/db";
import {
  completeLocalSetup,
  getDeviceSettings,
  updateDeviceSettings,
} from "@/data/deviceSettings";
import { LOCAL_SCHEMA_VERSION } from "@/data/migrations";

const scheduleEvaluation = vi.hoisted(() => ({
  evaluateSchedules: vi.fn(() =>
    Promise.resolve({
      schedulesEvaluated: 0,
      transactionsRecorded: 0,
      occurrencesSkipped: 0,
    }),
  ),
}));

const syncRuntime = vi.hoisted(() => ({
  getInMemoryAccessToken: vi.fn(() => "memory-token"),
  runSync: vi.fn(() =>
    Promise.resolve({
      status: "synced" as const,
      merged: {},
      uploadedFiles: 0,
    }),
  ),
}));

vi.mock("@/sync/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/sync/auth")>();
  return {
    ...actual,
    getInMemoryAccessToken: syncRuntime.getInMemoryAccessToken,
  };
});

vi.mock("@/sync/driveClient", () => ({
  GoogleDriveClient: class {},
}));

vi.mock("@/sync/syncEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/sync/syncEngine")>();
  return {
    ...actual,
    runSync: syncRuntime.runSync,
  };
});

vi.mock("@/data/scheduleEvaluation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/data/scheduleEvaluation")>();
  return {
    ...actual,
    evaluateSchedules: scheduleEvaluation.evaluateSchedules,
  };
});

describe("App", () => {
  beforeEach(async () => {
    window.history.replaceState(null, "", "#/");
    scheduleEvaluation.evaluateSchedules.mockClear();
    syncRuntime.runSync.mockClear();
    syncRuntime.getInMemoryAccessToken.mockReturnValue("memory-token");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    await ensureDatabaseReady(db);
    await completeLocalSetup(db);
  });

  it("redirects a new installation to setup", async () => {
    await updateDeviceSettings(db, {
      setupComplete: false,
      storageMode: "local",
    });
    window.history.replaceState(null, "", "#/");
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Set up Localedger" }),
    ).toBeInTheDocument();
  });

  it("completing local setup opens the transactions screen", async () => {
    const user = userEvent.setup();
    await updateDeviceSettings(db, {
      setupComplete: false,
      storageMode: "local",
    });
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Continue" }));

    expect(
      await screen.findAllByRole("heading", { name: "Transactions" }),
    ).not.toHaveLength(0);
    expect(await getDeviceSettings(db)).toMatchObject({
      storageMode: "local",
      setupComplete: true,
    });
  });

  it("keeps initialization failures visible instead of entering the app", async () => {
    await db.metadata.put({
      key: "schema",
      version: LOCAL_SCHEMA_VERSION + 1,
    });
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not initialize Localedger",
    );
    await db.metadata.put({
      key: "schema",
      version: LOCAL_SCHEMA_VERSION,
    });
  });

  it("opens the transactions screen by default and shows persistent-storage status", async () => {
    render(<App />);

    expect(
      (await screen.findAllByRole("heading", { name: "Transactions" })).length,
    ).toBeGreaterThan(0);
    await waitFor(() => {
      expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    });
  });

  it("navigates to labels and opens the add sheet", async () => {
    const user = userEvent.setup();
    render(<App />);

    const labelsLink = (
      await screen.findAllByRole("link", { name: "Labels" })
    ).at(0);
    if (!labelsLink) throw new Error("Labels navigation link was not rendered");
    await user.click(labelsLink);
    expect(
      screen.getAllByRole("heading", { name: "Labels" }).length,
    ).toBeGreaterThan(0);

    const addLabelButton = screen
      .getAllByRole("button", { name: "Add label" })
      .at(0);
    if (!addLabelButton) throw new Error("Add label button was not rendered");
    await user.click(addLabelButton);
    expect(
      screen.getByRole("dialog", { name: "Add label" }),
    ).toBeInTheDocument();
  });

  it("opens the account sheet and validates account fields", async () => {
    const user = userEvent.setup();
    render(<App />);

    const accountsLink = (
      await screen.findAllByRole("link", { name: "Accounts" })
    ).at(0);
    if (!accountsLink)
      throw new Error("Accounts navigation link was not rendered");
    await user.click(accountsLink);

    const addAccountButton = screen
      .getAllByRole("button", { name: "Add account" })
      .at(0);
    if (!addAccountButton) {
      throw new Error("Add account button was not rendered");
    }
    await user.click(addAccountButton);
    const sheet = screen.getByRole("dialog", { name: "Add account" });
    expect(within(sheet).getByLabelText("Name")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(within(sheet).getByRole("alert")).toBeInTheDocument();
  });

  it("navigates to payees and opens the add sheet", async () => {
    const user = userEvent.setup();
    render(<App />);

    const payeesLink = (
      await screen.findAllByRole("link", { name: "Payees" })
    ).at(0);
    if (!payeesLink) throw new Error("Payees navigation link was not rendered");
    await user.click(payeesLink);
    expect(
      screen.getAllByRole("heading", { name: "Payees" }).length,
    ).toBeGreaterThan(0);

    const addPayeeButton = screen
      .getAllByRole("button", { name: "Add payee" })
      .at(0);
    if (!addPayeeButton) {
      throw new Error("Add payee button was not rendered");
    }
    await user.click(addPayeeButton);
    expect(
      screen.getByRole("dialog", { name: "Add payee" }),
    ).toBeInTheDocument();
  });

  it("navigates to settings", async () => {
    const user = userEvent.setup();
    render(<App />);

    const settingsLink = (
      await screen.findAllByRole("link", { name: "Settings" })
    ).at(0);
    if (!settingsLink) throw new Error("Settings navigation link was not rendered");
    await user.click(settingsLink);

    expect(
      screen.getAllByRole("heading", { name: "Settings" }).length,
    ).toBeGreaterThan(0);
  });

  it("redirects unknown hash routes to transactions", async () => {
    window.history.replaceState(null, "", "#/unknown");
    render(<App />);

    expect(
      (await screen.findAllByRole("heading", { name: "Transactions" })).length,
    ).toBeGreaterThan(0);
  });

  it("evaluates schedules on open and on foreground", async () => {
    render(<App />);

    await waitFor(() => {
      expect(scheduleEvaluation.evaluateSchedules).toHaveBeenCalled();
    });
    const initialCalls = scheduleEvaluation.evaluateSchedules.mock.calls.length;

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    fireEvent(document, new Event("visibilitychange"));
    expect(scheduleEvaluation.evaluateSchedules).toHaveBeenCalledTimes(
      initialCalls,
    );

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => {
      expect(
        scheduleEvaluation.evaluateSchedules.mock.calls.length,
      ).toBeGreaterThan(initialCalls);
    });
  });

  it("starts Drive sync on open, on hidden, and for manual sync events", async () => {
    await updateDeviceSettings(db, {
      storageMode: "drive",
      setupComplete: true,
      googleClientId: "123456789-abc.apps.googleusercontent.com",
    });
    render(<App />);

    await waitFor(() => {
      expect(syncRuntime.runSync).toHaveBeenCalled();
    });
    const initialCalls = syncRuntime.runSync.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 0));

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => {
      expect(syncRuntime.runSync.mock.calls.length).toBeGreaterThan(
        initialCalls,
      );
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    fireEvent(window, new Event("localedger:sync-now"));
    await waitFor(() => {
      expect(syncRuntime.runSync.mock.calls.length).toBeGreaterThan(
        initialCalls + 1,
      );
    });
  });

  it("evaluates schedules after schedule changes and shows failures", async () => {
    scheduleEvaluation.evaluateSchedules.mockRejectedValueOnce(
      new Error("IndexedDB unavailable"),
    );
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Schedule evaluation failed: IndexedDB unavailable",
    );

    scheduleEvaluation.evaluateSchedules.mockResolvedValueOnce({
      schedulesEvaluated: 0,
      transactionsRecorded: 0,
      occurrencesSkipped: 0,
    });
    fireEvent(window, new Event("localedger:schedules-changed"));

    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });
});
