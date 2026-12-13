import { useEffect, useState } from "react";
import { format } from "date-fns";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  disconnectDrive,
  getDeviceSettings,
  type DeviceSettings,
  type PersistentStorageStatus,
} from "@/data/deviceSettings";
import { db, type LocaledgerDatabase } from "@/data/db";
import { getInMemoryAccessToken, googleAuthApi } from "@/sync/auth";
import {
  deriveSettingsSyncStatus,
  type SyncUiStatus,
} from "@/sync/status";

export interface SettingsScreenProps {
  database?: LocaledgerDatabase;
  persistentStorageStatus?: PersistentStorageStatus;
  online?: boolean;
  accessToken?: string;
  syncStatus?: SyncUiStatus;
  syncMessage?: string;
  onSyncNow?: () => void;
}

export function SettingsScreen({
  database = db,
  persistentStorageStatus = "unsupported",
  online = navigator.onLine,
  accessToken,
  syncStatus: syncStatusOverride,
  syncMessage: syncMessageProp,
  onSyncNow,
}: SettingsScreenProps): JSX.Element {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<DeviceSettings>();
  const [error, setError] = useState("");
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    void getDeviceSettings(database)
      .then((current) => {
        if (!cancelled) setSettings(current);
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(
            caught instanceof Error
              ? `Could not read settings: ${caught.message}`
              : "Could not read settings",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [database]);

  async function handleDisconnect(): Promise<void> {
    setError("");
    try {
      const updated = await disconnectDrive(database);
      googleAuthApi.clearAccessToken();
      setSettings(updated);
      setConfirmDisconnect(false);
      setSyncMessage("Google Drive disconnected. Local data is unchanged.");
    } catch (caught) {
      setError(
        caught instanceof Error
          ? `Could not disconnect Drive: ${caught.message}`
          : "Could not disconnect Drive",
      );
      setConfirmDisconnect(false);
    }
  }

  function handleSyncNow(): void {
    if (!settings) return;
    if (settings.storageMode === "local") {
      navigate("/setup/client-id?returnTo=settings");
      return;
    }
    if (!getInMemoryAccessToken() && !resolvedAccessToken) {
      navigate("/setup/client-id?returnTo=settings");
      return;
    }
    if (onSyncNow) {
      onSyncNow();
      return;
    }
    setSyncMessage("Localedger is starting a manual Drive sync.");
  }

  const resolvedAccessToken =
    accessToken === undefined ? getInMemoryAccessToken() : accessToken;
  const syncStatus =
    syncStatusOverride ??
    (settings &&
      deriveSettingsSyncStatus(settings, online, resolvedAccessToken));
  const lastSync =
    settings?.lastSync &&
    format(new Date(settings.lastSync), "dd MMM yyyy, h:mm a");

  return (
    <section aria-labelledby="settings-heading">
      <h1 id="settings-heading" className="text-2xl font-semibold">
        Settings
      </h1>

      {!settings ? (
        <p className="mt-6 text-sm text-gray-600 dark:text-gray-300" role="status">
          Loading settings...
        </p>
      ) : (
        <div className="mt-6 grid max-w-3xl gap-4">
          {error ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
              {error}
            </p>
          ) : null}

          <section className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
            <h2 className="font-semibold">Data mode</h2>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              {settings.storageMode === "drive"
                ? "Google Drive Sync"
                : "Local Data"}
            </p>
            {settings.storageMode === "local" ? (
              <Button
                className="mt-4"
                type="button"
                onClick={() =>
                  navigate("/setup/client-id?returnTo=settings")
                }
              >
                Set up Google Drive
              </Button>
            ) : (
              <Button
                className="mt-4"
                type="button"
                variant="secondary"
                onClick={() => navigate("/setup/client-id?returnTo=settings")}
              >
                Update Client ID
              </Button>
            )}
          </section>

          <section className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
            <h2 className="font-semibold">Sync status</h2>
            <p className="mt-2 text-sm" role="status">
              {syncStatus ?? "Loading"}
            </p>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
              {lastSync ? `Last successful sync: ${lastSync}` : "No successful sync yet"}
            </p>
            <Button
              className="mt-4"
              type="button"
              variant="secondary"
              onClick={handleSyncNow}
            >
              Sync now
            </Button>
            {(syncMessageProp ?? syncMessage) ? (
              <p className="mt-3 text-sm text-gray-600 dark:text-gray-300" role="status">
                {syncMessageProp ?? syncMessage}
              </p>
            ) : null}
          </section>

          <section className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
            <h2 className="font-semibold">Browser storage</h2>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              Persistent storage: {persistentStorageStatus}
            </p>
            {settings.googleClientId ? (
              <p className="mt-2 break-all text-sm text-gray-600 dark:text-gray-300">
                Client ID: {settings.googleClientId}
              </p>
            ) : (
              <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
                Client ID: not configured
              </p>
            )}
          </section>

          {settings.storageMode === "drive" ? (
            <section className="rounded-xl border border-red-200 bg-white p-4 dark:border-red-900 dark:bg-gray-900">
              <h2 className="font-semibold">Disconnect Drive</h2>
              <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
                Keep local data and stop using Google Drive sync.
              </p>
              <Button
                className="mt-4"
                type="button"
                variant="danger"
                onClick={() => setConfirmDisconnect(true)}
              >
                Disconnect Drive
              </Button>
            </section>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={confirmDisconnect}
        title="Disconnect Google Drive?"
        description="Localedger will keep all local data and switch this browser to Local Data."
        confirmLabel="Disconnect"
        onConfirm={() => void handleDisconnect()}
        onCancel={() => setConfirmDisconnect(false)}
      />
    </section>
  );
}
