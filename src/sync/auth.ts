export const GOOGLE_DRIVE_APPDATA_SCOPE =
  "https://www.googleapis.com/auth/drive.appdata";

export type GoogleAuthErrorCode =
  | "cancelled"
  | "network"
  | "origin_mismatch"
  | "silent_renewal_failed"
  | "token_missing";

export class GoogleAuthError extends Error {
  readonly code: GoogleAuthErrorCode;

  constructor(code: GoogleAuthErrorCode, message: string) {
    super(message);
    this.name = "GoogleAuthError";
    this.code = code;
  }
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
  error_uri?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: "" | "consent" }) => void;
}

interface GoogleIdentityServices {
  accounts: {
    oauth2: {
      initTokenClient: (config: {
        client_id: string;
        scope: string;
        callback: (response: GoogleTokenResponse) => void;
        error_callback?: (error: unknown) => void;
      }) => GoogleTokenClient;
      revoke?: (token: string, callback?: () => void) => void;
    };
  };
}

declare global {
  interface Window {
    google?: GoogleIdentityServices;
  }
}

export function isValidGoogleClientId(clientId: string): boolean {
  return /^[A-Za-z0-9-]+(?:-[A-Za-z0-9-]+)*\.apps\.googleusercontent\.com$/.test(
    clientId.trim(),
  );
}

export function formatGoogleAuthError(error: unknown): string {
  if (error instanceof GoogleAuthError) {
    if (error.code === "origin_mismatch") {
      return "Google rejected this page's origin. Check the authorized JavaScript origins in your Google OAuth Client ID settings.";
    }
    if (error.code === "cancelled") {
      return "Google sign-in was cancelled. Localedger remains available in local mode.";
    }
    if (error.code === "silent_renewal_failed") {
      return "Sign in to resume Drive sync.";
    }
    if (error.code === "token_missing") {
      return "Google did not return an access token. Try sign-in again.";
    }
    return "Could not reach Google. Check your connection and try again.";
  }
  return "Google authentication failed. Localedger remains usable.";
}

let inMemoryAccessToken: { value: string; expiresAt: number } | undefined;

export function getInMemoryAccessToken(now = Date.now()): string | undefined {
  if (!inMemoryAccessToken || inMemoryAccessToken.expiresAt <= now) {
    inMemoryAccessToken = undefined;
    return undefined;
  }
  return inMemoryAccessToken.value;
}

export function clearInMemoryAccessToken(): void {
  inMemoryAccessToken = undefined;
}

export interface GoogleAuthApi {
  requestAccessToken: (
    clientId: string,
    prompt: "" | "consent",
  ) => Promise<string>;
  clearAccessToken: () => void;
}

export const googleAuthApi: GoogleAuthApi = {
  requestAccessToken: requestGoogleAccessToken,
  clearAccessToken: clearInMemoryAccessToken,
};

export async function ensureGoogleIdentityServices(
  documentRef: Document = document,
  windowRef: Window & typeof globalThis = window,
): Promise<void> {
  if (windowRef.google) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const existing = documentRef.querySelector<HTMLScriptElement>(
      'script[data-google-identity-services="true"]',
    );
    if (existing) {
      if (windowRef.google) {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () =>
          reject(
            new GoogleAuthError(
              "network",
              "Could not load Google Identity Services",
            ),
          ),
        { once: true },
      );
      return;
    }

    const script = documentRef.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.dataset.googleIdentityServices = "true";
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener(
      "error",
      () =>
        reject(
          new GoogleAuthError(
            "network",
            "Could not load Google Identity Services",
          ),
        ),
      { once: true },
    );
    documentRef.head.append(script);
  });
}

export async function requestGoogleAccessToken(
  clientId: string,
  prompt: "" | "consent",
): Promise<string> {
  await ensureGoogleIdentityServices();

  if (!window.google) {
    throw new GoogleAuthError(
      "network",
      "Google Identity Services is unavailable",
    );
  }

  return new Promise<string>((resolve, reject) => {
    const client = window.google?.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_DRIVE_APPDATA_SCOPE,
      callback: (response) => {
        if (response.error) {
          const combined =
            `${response.error} ${response.error_description ?? ""}`.toLowerCase();
          if (
            combined.includes("origin_mismatch") ||
            combined.includes("origin mismatch")
          ) {
            reject(
              new GoogleAuthError(
                "origin_mismatch",
                "The OAuth origin is not authorized",
              ),
            );
            return;
          }
          if (
            response.error === "access_denied" ||
            response.error === "popup_closed" ||
            response.error === "popup_closed_by_user"
          ) {
            reject(
              new GoogleAuthError(
                prompt === "" ? "silent_renewal_failed" : "cancelled",
                "Google sign-in was cancelled",
              ),
            );
            return;
          }
          reject(
            new GoogleAuthError(
              "network",
              response.error_description ?? "Google authentication failed",
            ),
          );
          return;
        }
        if (!response.access_token) {
          reject(
            new GoogleAuthError(
              "token_missing",
              "Google did not return an access token",
            ),
          );
          return;
        }

        const expiresInSeconds =
          typeof response.expires_in === "number" && response.expires_in > 0
            ? response.expires_in
            : 3600;
        inMemoryAccessToken = {
          value: response.access_token,
          expiresAt: Date.now() + expiresInSeconds * 1000,
        };
        resolve(response.access_token);
      },
    });
    if (!client) {
      reject(new GoogleAuthError("network", "Could not start Google sign-in"));
      return;
    }
    client.requestAccessToken({ prompt });
  });
}
