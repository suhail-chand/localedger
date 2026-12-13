import type { DeviceSettings } from "@/data/deviceSettings";

export type SettingsSyncStatus =
  | "local"
  | "synced"
  | "changes pending"
  | "offline"
  | "sign-in needed";

export type SyncUiStatus =
  | "Synced"
  | "Syncing"
  | "Changes pending"
  | "Offline"
  | "Sign-in needed"
  | "Error"
  | "Corrupt/recovery needed";

export function deriveSettingsSyncStatus(
  settings: DeviceSettings,
  online: boolean,
  accessToken?: string,
): SettingsSyncStatus {
  if (settings.storageMode === "local") {
    return "local";
  }
  if (!online) {
    return "offline";
  }
  if (!accessToken) {
    return "sign-in needed";
  }
  return settings.lastSync ? "synced" : "changes pending";
}
