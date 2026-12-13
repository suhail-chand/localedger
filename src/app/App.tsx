import { useCallback, useEffect, useRef, useState } from "react";
import { HashRouter, Navigate, NavLink, Route, Routes } from "react-router-dom";
import {
  CircleDollarSign,
  FolderTree,
  Tags,
  Users,
  ArrowLeftRight,
  CalendarClock,
  Settings,
} from "lucide-react";

import {
  completeLocalSetup,
  getDeviceSettings,
  initializeDeviceSettings,
  requestPersistentStorage,
  updateDeviceSettings,
  type DeviceSettings,
  type PersistentStorageStatus,
} from "@/data/deviceSettings";
import { db, ensureDatabaseReady } from "@/data/db";
import { evaluateSchedules } from "@/data/scheduleEvaluation";
import { AccountsScreen } from "@/features/accounts/AccountsScreen";
import { CategoriesScreen } from "@/features/categories/CategoriesScreen";
import { PayeesScreen } from "@/features/payees/PayeesScreen";
import { LabelsScreen } from "@/features/labels/LabelsScreen";
import { TransactionsScreen } from "@/features/transactions/TransactionsScreen";
import { SchedulesScreen } from "@/features/schedules/SchedulesScreen";
import { SetupScreen } from "@/features/setup/SetupScreen";
import { ClientIdScreen } from "@/features/setup/ClientIdScreen";
import { SettingsScreen } from "@/features/settings/SettingsScreen";
import { getInMemoryAccessToken } from "@/sync/auth";
import { GoogleDriveClient } from "@/sync/driveClient";
import { runSync, type FirstSyncSummary } from "@/sync/syncEngine";
import type { SyncUiStatus } from "@/sync/status";
import {
  AuthError,
  ConflictError,
  CorruptDataError,
  NetworkError,
  QuotaError,
  SchemaTooNewError,
  SyncCancelledError,
} from "@/sync/syncTypes";

const navigation = [
  { to: "/transactions", label: "Transactions", icon: ArrowLeftRight },
  { to: "/schedules", label: "Schedules", icon: CalendarClock },
  { to: "/accounts", label: "Accounts", icon: CircleDollarSign },
  { to: "/categories", label: "Categories", icon: FolderTree },
  { to: "/payees", label: "Payees", icon: Users },
  { to: "/labels", label: "Labels", icon: Tags },
  { to: "/settings", label: "Settings", icon: Settings },
];

export default function App() {
  const [storageStatus, setStorageStatus] =
    useState<PersistentStorageStatus>("checking");
  const [scheduleError, setScheduleError] = useState("");
  const [deviceSettings, setDeviceSettings] = useState<DeviceSettings>();
  const [initializationError, setInitializationError] = useState("");
  const [appReady, setAppReady] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncUiStatus>("Changes pending");
  const [syncError, setSyncError] = useState("");
  const syncingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      await ensureDatabaseReady(db);
      const settings = await initializeDeviceSettings(db);
      const status = await requestPersistentStorage(
        navigator.storage as
          | {
              persist?: () => Promise<boolean>;
              persisted?: () => Promise<boolean>;
            }
          | undefined,
      );
      if (!cancelled) {
        setStorageStatus(status);
        setDeviceSettings(settings);
        setAppReady(true);
        setInitializationError("");
      }
    })().catch((caught) => {
      if (!cancelled) {
        setStorageStatus("error");
        setInitializationError(
          caught instanceof Error
            ? `Could not initialize Localedger: ${caught.message}`
            : "Could not initialize Localedger",
        );
        setAppReady(true);
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const performSync = useCallback(async (): Promise<void> => {
    if (syncingRef.current) {
      return;
    }
    const settings = await getDeviceSettings(db);
    if (!settings || settings.storageMode !== "drive") {
      setSyncStatus("Changes pending");
      return;
    }
    if (!navigator.onLine) {
      setSyncStatus("Offline");
      setSyncError("Local changes will sync when you reconnect.");
      return;
    }
    const token = getInMemoryAccessToken();
    if (!token) {
      setSyncStatus("Sign-in needed");
      setSyncError("Sign in to resume Drive sync.");
      return;
    }

    syncingRef.current = true;
    setSyncStatus("Syncing");
    setSyncError("");
    try {
      const result = await runSync(
        db,
        new GoogleDriveClient(token),
        settings.deviceId,
        {
          confirmBothPopulated: (summary: FirstSyncSummary) =>
            window.confirm(
              `Google Drive and this device both contain data (${summary.localRecordCount} local records, ${summary.remoteRecordCount} remote records). Merge the two sides? A recoverable snapshot will be kept before merging.`,
            ),
        },
      );
      if (result.status === "synced") {
        const syncedAt = new Date().toISOString();
        const updated = await updateDeviceSettings(db, { lastSync: syncedAt });
        setDeviceSettings(updated);
        setSyncStatus("Synced");
      }
    } catch (caught) {
      if (caught instanceof AuthError) {
        setSyncStatus("Sign-in needed");
        setSyncError("Sign in to resume Drive sync.");
      } else if (
        caught instanceof CorruptDataError ||
        caught instanceof SchemaTooNewError
      ) {
        setSyncStatus("Corrupt/recovery needed");
        setSyncError(
          caught instanceof Error
            ? caught.message
            : "A corrupt or incompatible Drive file stopped sync.",
        );
      } else if (caught instanceof NetworkError) {
        setSyncStatus("Offline");
        setSyncError("Drive is unavailable. Local data remains safe.");
      } else if (caught instanceof QuotaError) {
        setSyncStatus("Error");
        setSyncError("Google Drive quota was exceeded. Local data remains safe.");
      } else if (caught instanceof ConflictError) {
        setSyncStatus("Error");
        setSyncError("The remote Drive state changed. Try Sync now again.");
      } else if (caught instanceof SyncCancelledError) {
        setSyncStatus("Changes pending");
        setSyncError("First-sync merge was cancelled. No data was replaced.");
      } else {
        setSyncStatus("Error");
        setSyncError(
          caught instanceof Error
            ? caught.message
            : "Sync failed. Local data remains safe.",
        );
      }
    } finally {
      syncingRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!appReady) {
      return;
    }

    void performSync();

    function handleVisibilityChange(): void {
      if (document.visibilityState === "hidden") {
        void performSync();
      }
    }
    function handleSyncNow(): void {
      void performSync();
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("localedger:sync-now", handleSyncNow);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("localedger:sync-now", handleSyncNow);
    };
  }, [appReady, performSync]);

  useEffect(() => {
    if (!appReady) {
      return;
    }

    let cancelled = false;
    let evaluating = false;

    async function evaluateInForeground(): Promise<void> {
      if (cancelled || evaluating || document.visibilityState === "hidden") {
        return;
      }

      evaluating = true;
      try {
        await ensureDatabaseReady(db);
        if (cancelled) return;
        await evaluateSchedules(db);
        if (!cancelled) {
          setScheduleError("");
        }
      } catch (caught) {
        if (!cancelled) {
          setScheduleError(
            caught instanceof Error
              ? `Schedule evaluation failed: ${caught.message}`
              : "Schedule evaluation failed",
          );
        }
      } finally {
        evaluating = false;
      }
    }

    function handleVisibilityChange(): void {
      if (document.visibilityState === "visible") {
        void evaluateInForeground();
      }
    }

    function handleSchedulesChanged(): void {
      void evaluateInForeground();
    }

    void evaluateInForeground();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener(
      "localedger:schedules-changed",
      handleSchedulesChanged,
    );

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener(
        "localedger:schedules-changed",
        handleSchedulesChanged,
      );
    };
  }, [appReady]);

  return (
    <HashRouter
      future={{
        v7_startTransition: true,
        v7_relativeSplatPath: true,
      }}
    >
      {!appReady ? (
        <main className="min-h-screen bg-gray-50 p-4 text-gray-900 dark:bg-gray-950 dark:text-gray-100">
          <p role="status">Initializing Localedger...</p>
        </main>
      ) : initializationError ? (
        <main className="min-h-screen bg-gray-50 p-4 text-gray-900 dark:bg-gray-950 dark:text-gray-100">
          <p
            role="alert"
            className="mx-auto max-w-xl rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
          >
            {initializationError}
          </p>
        </main>
      ) : !deviceSettings?.setupComplete ? (
        <Routes>
          <Route
            path="/setup"
            element={
              <SetupScreen
                onCompleteLocal={async () => {
                  const settings = await completeLocalSetup(db);
                  setDeviceSettings(settings);
                }}
              />
            }
          />
          <Route path="/setup/client-id" element={<ClientIdScreen />} />
          <Route path="*" element={<Navigate to="/setup" replace />} />
        </Routes>
      ) : (
        <div className="min-h-screen bg-gray-50 text-gray-900 dark:bg-gray-950 dark:text-gray-100 md:grid md:grid-cols-[14rem_minmax(0,1fr)]">
          <aside className="hidden border-r border-gray-200 bg-white px-4 py-6 dark:border-gray-800 dark:bg-gray-900 md:flex md:flex-col">
            <div className="flex items-center gap-3 px-3">
              <img
                src={`./icons/brand/favicon.png`}
                alt="Localedger"
                className="h-9 w-9 shrink-0 object-contain"
              />
              <h1 className="text-xl font-semibold tracking-tight">
                Localedger
              </h1>
            </div>
            <nav className="mt-8 space-y-1" aria-label="Reference data">
              {navigation.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  className={({ isActive }) =>
                    `flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 ${
                      isActive
                        ? "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300"
                        : "text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
                    }`
                  }
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  {label}
                </NavLink>
              ))}
            </nav>
            <p className="mt-auto px-3 text-xs text-gray-500" role="status">
              Persistent storage: {storageStatus}
            </p>
          </aside>

          <main className="min-w-0 pb-24 md:pb-0">
            <header className="flex h-14 items-center border-b border-gray-200 bg-white px-4 dark:border-gray-800 dark:bg-gray-900 md:hidden">
              <div className="flex items-center gap-2">
                <img
                  src={`./icons/brand/favicon.png`}
                  alt="Localedger"
                  className="h-8 w-8 shrink-0 object-contain"
                />
                <h1 className="font-semibold tracking-tight">Localedger</h1>
              </div>
            </header>
            <div className="p-4 md:p-8">
              {scheduleError ? (
                <p
                  role="alert"
                  className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
                >
                  {scheduleError}
                </p>
              ) : null}
              {syncError ? (
                <p
                  role="alert"
                  className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
                >
                  {syncError}
                </p>
              ) : null}
              <Routes>
                <Route
                  path="/"
                  element={<Navigate to="/transactions" replace />}
                />
                <Route
                  path="/setup"
                  element={<Navigate to="/transactions" replace />}
                />
                <Route path="/transactions" element={<TransactionsScreen />} />
                <Route path="/schedules" element={<SchedulesScreen />} />
                <Route path="/accounts" element={<AccountsScreen />} />
                <Route path="/categories" element={<CategoriesScreen />} />
                <Route path="/payees" element={<PayeesScreen />} />
                <Route path="/labels" element={<LabelsScreen />} />
                <Route
                  path="/settings"
                  element={
                    <SettingsScreen
                      persistentStorageStatus={storageStatus}
                      syncStatus={syncStatus}
                      syncMessage={syncError}
                      onSyncNow={() =>
                        window.dispatchEvent(new Event("localedger:sync-now"))
                      }
                    />
                  }
                />
                <Route
                  path="/setup/client-id"
                  element={<ClientIdScreen />}
                />
                <Route
                  path="*"
                  element={<Navigate to="/transactions" replace />}
                />
              </Routes>
            </div>
          </main>

          <nav
            className="fixed inset-x-0 bottom-0 z-30 flex gap-6 overflow-x-auto px-4 h-16 grid-cols-6 border-t border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900 md:hidden"
            aria-label="Reference data mobile"
          >
            {navigation.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  `flex min-h-16 flex-col items-center justify-center gap-1 text-xs ${
                    isActive
                      ? "text-blue-700 dark:text-blue-300"
                      : "text-gray-600 dark:text-gray-300"
                  }`
                }
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                {label}
              </NavLink>
            ))}
          </nav>
        </div>
      )}
    </HashRouter>
  );
}
