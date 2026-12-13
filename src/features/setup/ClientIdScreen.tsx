import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { Button } from "@/components/Button";
import { getDeviceSettings, updateDeviceSettings } from "@/data/deviceSettings";
import { db, type LocaledgerDatabase } from "@/data/db";
import {
  formatGoogleAuthError,
  googleAuthApi,
  isValidGoogleClientId,
  type GoogleAuthApi,
} from "@/sync/auth";

export interface ClientIdScreenProps {
  database?: LocaledgerDatabase;
  authApi?: GoogleAuthApi;
  onConnected?: () => void;
}

export function ClientIdScreen({
  database = db,
  authApi = googleAuthApi,
  onConnected,
}: ClientIdScreenProps): JSX.Element {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const returnTo = searchParams.get("returnTo");
  const [clientId, setClientId] = useState("");
  const [saved, setSaved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void getDeviceSettings(database)
      .then((settings) => {
        if (!cancelled) {
          const existing = settings?.googleClientId?.trim() ?? "";
          setClientId(existing);
          setSaved(Boolean(existing));
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(
            caught instanceof Error
              ? `Could not read device settings: ${caught.message}`
              : "Could not read device settings",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [database]);

  async function handleSave(): Promise<void> {
    const trimmed = clientId.trim();
    if (!isValidGoogleClientId(trimmed)) {
      setError(
        "Enter a Google OAuth Client ID ending in .apps.googleusercontent.com.",
      );
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      await updateDeviceSettings(database, {
        googleClientId: trimmed,
        storageMode: "drive",
      });
      setSaved(true);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? `Could not save the Client ID: ${caught.message}`
          : "Could not save the Client ID",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignIn(): Promise<void> {
    setSubmitting(true);
    setError("");
    try {
      await authApi.requestAccessToken(clientId.trim(), "consent");
      const settings = await updateDeviceSettings(database, {
        googleClientId: clientId.trim(),
        storageMode: "drive",
        setupComplete: true,
      });
      onConnected?.();
      if (settings.setupComplete) {
        navigate(returnTo === "settings" ? "/settings" : "/transactions", {
          replace: true,
        });
      }
    } catch (caught) {
      setError(formatGoogleAuthError(caught));
    } finally {
      setSubmitting(false);
    }
  }

  function handleCancel(): void {
    authApi.clearAccessToken();
    navigate(returnTo === "settings" ? "/settings" : "/setup", {
      replace: true,
    });
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-xl items-center px-4 py-8">
      <section className="w-full" aria-labelledby="client-id-heading">
        <h1
          id="client-id-heading"
          className="text-2xl font-semibold tracking-tight"
        >
          Google Drive setup
        </h1>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
          Enter your Google OAuth web Client ID. It stays on this device and is
          never stored in your records or Drive.
        </p>
        <p className="mt-3 text-sm text-gray-600 dark:text-gray-300">
          <a
            className="font-medium text-blue-700 underline dark:text-blue-300"
            href="https://github.com/suhail-chand/localedger#google-drive-client-id"
          >
            Google Cloud setup guide
          </a>
        </p>

        <label
          className="mt-6 block text-sm font-medium"
          htmlFor="google-client-id"
        >
          Google OAuth Client ID
        </label>
        <input
          id="google-client-id"
          className="mt-2 min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-base dark:border-gray-700 dark:bg-gray-900"
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={clientId}
          onChange={(event) => {
            setClientId(event.target.value);
            setSaved(false);
            setError("");
          }}
          aria-describedby="google-client-id-help"
        />
        <p
          id="google-client-id-help"
          className="mt-2 text-xs text-gray-500 dark:text-gray-400"
        >
          Format: 123456789-abc.apps.googleusercontent.com
        </p>

        {error ? (
          <p
            className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
            role="alert"
          >
            {error}
          </p>
        ) : null}

        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <Button
            type="button"
            variant="secondary"
            disabled={submitting}
            onClick={() => void handleSave()}
          >
            {submitting && !saved ? "Saving..." : "Save Client ID"}
          </Button>
          <Button
            type="button"
            disabled={!saved || submitting}
            onClick={() => void handleSignIn()}
          >
            {submitting && saved ? "Connecting..." : "Sign in to Google"}
          </Button>
        </div>
        <Button
          className="mt-3 w-full"
          type="button"
          variant="secondary"
          disabled={submitting}
          onClick={handleCancel}
        >
          Cancel
        </Button>
      </section>
    </main>
  );
}
