import "fake-indexeddb/auto";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";

import {
  createDatabase,
  ensureDatabaseReady,
  type LocaledgerDatabase,
} from "@/data/db";
import {
  initializeDeviceSettings,
  updateDeviceSettings,
} from "@/data/deviceSettings";
import { SettingsScreen } from "./SettingsScreen";
import { deriveSettingsSyncStatus } from "@/sync/status";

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
  props: {
    persistentStorageStatus?: "granted" | "denied" | "unsupported" | "error";
    online?: boolean;
    accessToken?: string;
    onSyncNow?: () => void;
  } = {},
) {
  render(
    <MemoryRouter>
      <SettingsScreen
        database={database}
        persistentStorageStatus={props.persistentStorageStatus}
        online={props.online}
        accessToken={props.accessToken}
        onSyncNow={props.onSyncNow}
      />
    </MemoryRouter>,
  );
}

describe("SettingsScreen", () => {
  it("shows local mode and persistent storage status", async () => {
    const database = await setupDatabase("settings-local");
    renderScreen(database, { persistentStorageStatus: "granted" });

    expect(await screen.findByText("Local Data")).toBeInTheDocument();
    expect(screen.getByText("Persistent storage: granted")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set up Google Drive" })).toBeEnabled();
  });

  it("shows Drive mode and signs into the Client ID flow", async () => {
    const database = await setupDatabase("settings-drive");
    await updateDeviceSettings(database, {
      storageMode: "drive",
      googleClientId: "123456789-abc.apps.googleusercontent.com",
      setupComplete: true,
    });
    renderScreen(database, {
      persistentStorageStatus: "denied",
      online: true,
      accessToken: "memory-token",
    });

    expect(await screen.findByText("Google Drive Sync")).toBeInTheDocument();
    expect(screen.getByText(/123456789-abc/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update Client ID" })).toBeEnabled();
  });

  it("derives sync status for offline, sign-in and synced states", async () => {
    const database = await setupDatabase("settings-status");
    await initializeDeviceSettings(database);
    const settings = await updateDeviceSettings(database, {
      storageMode: "drive",
      lastSync: "2026-11-26T18:00:00.000Z",
      setupComplete: true,
    });

    expect(deriveSettingsSyncStatus(settings, false, "token")).toBe("offline");
    expect(deriveSettingsSyncStatus(settings, true)).toBe("sign-in needed");
    expect(deriveSettingsSyncStatus(settings, true, "token")).toBe("synced");
  });

  it("dispatches a manual sync callback", async () => {
    const database = await setupDatabase("settings-manual-sync");
    const user = userEvent.setup();
    let manualSyncs = 0;
    await updateDeviceSettings(database, {
      storageMode: "drive",
      googleClientId: "123456789-abc.apps.googleusercontent.com",
      setupComplete: true,
    });
    renderScreen(database, {
      accessToken: "memory-token",
      onSyncNow: () => {
        manualSyncs += 1;
      },
    });

    await user.click(await screen.findByRole("button", { name: "Sync now" }));
    expect(manualSyncs).toBe(1);
  });

  it("disconnects Drive only after confirmation", async () => {
    const database = await setupDatabase("settings-disconnect");
    const user = userEvent.setup();
    await updateDeviceSettings(database, {
      storageMode: "drive",
      googleClientId: "123456789-abc.apps.googleusercontent.com",
      setupComplete: true,
    });
    renderScreen(database, { accessToken: "memory-token" });

    await user.click(await screen.findByRole("button", { name: "Disconnect Drive" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Disconnect Drive" }));
    await user.click(await screen.findByRole("button", { name: "Disconnect" }));
    await waitFor(() =>
      expect(screen.getByText("Local Data")).toBeInTheDocument(),
    );
  });
});
