import { useState } from "react";
import { HardDrive, Cloud } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/Button";

export interface SetupScreenProps {
  onCompleteLocal: () => Promise<void>;
}

export function SetupScreen({
  onCompleteLocal,
}: SetupScreenProps): JSX.Element {
  const navigate = useNavigate();
  const [choice, setChoice] = useState<"local" | "drive">("local");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleContinue(): Promise<void> {
    if (choice === "drive") {
      navigate("/setup/client-id");
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      await onCompleteLocal();
      navigate("/transactions", { replace: true });
    } catch (caught) {
      setError(
        caught instanceof Error
          ? `Could not complete setup: ${caught.message}`
          : "Could not complete setup",
      );
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-xl items-center px-4 py-8">
      <section className="w-full" aria-labelledby="setup-heading">
        <h1
          id="setup-heading"
          className="text-2xl font-semibold tracking-tight"
        >
          Set up Localedger
        </h1>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
          Choose where this app keeps your data.
        </p>

        <fieldset className="mt-6 space-y-3">
          <legend className="sr-only">Data storage mode</legend>
          <label
            className={`flex min-h-24 cursor-pointer items-start gap-3 rounded-xl border p-4 ${
              choice === "local"
                ? "border-blue-600 ring-2 ring-blue-100 dark:ring-blue-950"
                : "border-gray-300 dark:border-gray-700"
            }`}
          >
            <input
              className="mt-1 h-5 w-5"
              type="radio"
              name="storage-mode"
              value="local"
              checked={choice === "local"}
              onChange={() => setChoice("local")}
            />
            <HardDrive className="mt-0.5 h-6 w-6 shrink-0" aria-hidden="true" />
            <span>
              <span className="block font-semibold">Local Data</span>
              <span className="mt-1 block text-sm text-gray-600 dark:text-gray-300">
                Data stays in this browser. Clearing browser data or switching
                devices may lose it; export backups regularly.
              </span>
            </span>
          </label>

          <label
            className={`flex min-h-24 cursor-pointer items-start gap-3 rounded-xl border p-4 ${
              choice === "drive"
                ? "border-blue-600 ring-2 ring-blue-100 dark:ring-blue-950"
                : "border-gray-300 dark:border-gray-700"
            }`}
          >
            <input
              className="mt-1 h-5 w-5"
              type="radio"
              name="storage-mode"
              value="drive"
              checked={choice === "drive"}
              onChange={() => setChoice("drive")}
            />
            <Cloud className="mt-0.5 h-6 w-6 shrink-0" aria-hidden="true" />
            <span>
              <span className="block font-semibold">Google Drive Sync</span>
              <span className="mt-1 block text-sm text-gray-600 dark:text-gray-300">
                Store a private copy in your Google Drive and sync between
                devices.
              </span>
            </span>
          </label>
        </fieldset>

        {error ? (
          <p
            className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
            role="alert"
          >
            {error}
          </p>
        ) : null}

        <Button
          className="mt-6 w-full"
          type="button"
          disabled={submitting}
          onClick={() => void handleContinue()}
        >
          {submitting ? "Setting up..." : "Continue"}
        </Button>
      </section>
    </main>
  );
}
