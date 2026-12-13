import "fake-indexeddb/auto";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createDatabase,
  ensureDatabaseReady,
  type LocaledgerDatabase,
} from "@/data/db";
import {
  getDeviceSettings,
  initializeDeviceSettings,
} from "@/data/deviceSettings";
import { GoogleAuthError } from "@/sync/auth";
import { ClientIdScreen } from "./ClientIdScreen";

const databases: LocaledgerDatabase[] = [];

async function setupDatabase(name: string): Promise<LocaledgerDatabase> {
  const database = createDatabase(name);
  databases.push(database);
  await ensureDatabaseReady(database);
  await initializeDeviceSettings(database);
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

function renderScreen(
  database: LocaledgerDatabase,
  authApi: {
    requestAccessToken: (
      clientId: string,
      prompt: "" | "consent",
    ) => Promise<string>;
    clearAccessToken: () => void;
  },
) {
  render(
    <MemoryRouter>
      <ClientIdScreen database={database} authApi={authApi} />
    </MemoryRouter>,
  );
}

describe("ClientIdScreen", () => {
  it("rejects an invalid Client ID", async () => {
    const database = await setupDatabase("client-id-invalid");
    const user = userEvent.setup();
    renderScreen(database, {
      requestAccessToken: vi.fn(() => Promise.resolve("token")),
      clearAccessToken: vi.fn(),
    });

    await user.type(
      await screen.findByLabelText("Google OAuth Client ID"),
      "bad",
    );
    await user.click(screen.getByRole("button", { name: "Save Client ID" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      ".apps.googleusercontent.com",
    );
  });

  it("saves a valid Client ID device-locally", async () => {
    const database = await setupDatabase("client-id-save");
    const user = userEvent.setup();
    renderScreen(database, {
      requestAccessToken: vi.fn(() => Promise.resolve("token")),
      clearAccessToken: vi.fn(),
    });

    await user.type(
      await screen.findByLabelText("Google OAuth Client ID"),
      "123456789-abc.apps.googleusercontent.com",
    );
    await user.click(screen.getByRole("button", { name: "Save Client ID" }));

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Sign in to Google" }),
      ).toBeEnabled(),
    );
    expect(await getDeviceSettings(database)).toMatchObject({
      googleClientId: "123456789-abc.apps.googleusercontent.com",
      storageMode: "drive",
    });
  });

  it("completes setup after successful sign-in", async () => {
    const database = await setupDatabase("client-id-success");
    const user = userEvent.setup();
    const requestAccessToken = vi.fn(() =>
      Promise.resolve("memory-only-token"),
    );
    renderScreen(database, {
      requestAccessToken,
      clearAccessToken: vi.fn(),
    });

    await user.type(
      await screen.findByLabelText("Google OAuth Client ID"),
      "123456789-abc.apps.googleusercontent.com",
    );
    await user.click(screen.getByRole("button", { name: "Save Client ID" }));
    await user.click(
      await screen.findByRole("button", { name: "Sign in to Google" }),
    );

    await waitFor(() =>
      expect(requestAccessToken).toHaveBeenCalledWith(
        "123456789-abc.apps.googleusercontent.com",
        "consent",
      ),
    );
    expect(await getDeviceSettings(database)).toMatchObject({
      storageMode: "drive",
      setupComplete: true,
    });
  });

  it("shows origin mismatch and keeps local setup usable", async () => {
    const database = await setupDatabase("client-id-origin");
    const user = userEvent.setup();
    renderScreen(database, {
      requestAccessToken: vi.fn(() =>
        Promise.reject(
          new GoogleAuthError("origin_mismatch", "origin mismatch"),
        ),
      ),
      clearAccessToken: vi.fn(),
    });

    await user.type(
      await screen.findByLabelText("Google OAuth Client ID"),
      "123456789-abc.apps.googleusercontent.com",
    );
    await user.click(screen.getByRole("button", { name: "Save Client ID" }));
    await user.click(
      await screen.findByRole("button", { name: "Sign in to Google" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "authorized JavaScript origins",
    );
  });

  it("shows cancellation and does not mark setup complete", async () => {
    const database = await setupDatabase("client-id-cancelled");
    const user = userEvent.setup();
    renderScreen(database, {
      requestAccessToken: vi.fn(() =>
        Promise.reject(new GoogleAuthError("cancelled", "cancelled")),
      ),
      clearAccessToken: vi.fn(),
    });

    await user.type(
      await screen.findByLabelText("Google OAuth Client ID"),
      "123456789-abc.apps.googleusercontent.com",
    );
    await user.click(screen.getByRole("button", { name: "Save Client ID" }));
    await user.click(
      await screen.findByRole("button", { name: "Sign in to Google" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "remains available",
    );
    expect(await getDeviceSettings(database)).toMatchObject({
      setupComplete: false,
    });
  });
});
