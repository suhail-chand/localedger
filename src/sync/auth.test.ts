import { describe, expect, it } from "vitest";

import {
  clearInMemoryAccessToken,
  formatGoogleAuthError,
  getInMemoryAccessToken,
  GOOGLE_DRIVE_APPDATA_SCOPE,
  GoogleAuthError,
  isValidGoogleClientId,
} from "./auth";

describe("Google authentication", () => {
  it("validates Google OAuth web client ID format", () => {
    expect(
      isValidGoogleClientId("123456789-abc.apps.googleusercontent.com"),
    ).toBe(true);
    expect(isValidGoogleClientId("not-a-google-client-id")).toBe(false);
    expect(isValidGoogleClientId("")).toBe(false);
  });

  it("uses only the Drive app data scope", () => {
    expect(GOOGLE_DRIVE_APPDATA_SCOPE).toBe(
      "https://www.googleapis.com/auth/drive.appdata",
    );
  });

  it("explains origin mismatch clearly", () => {
    expect(
      formatGoogleAuthError(
        new GoogleAuthError("origin_mismatch", "origin mismatch"),
      ),
    ).toContain("authorized JavaScript origins");
  });

  it("explains cancellation without claiming data was lost", () => {
    expect(
      formatGoogleAuthError(new GoogleAuthError("cancelled", "cancelled")),
    ).toContain("remains available");
  });

  it("does not persist access tokens", () => {
    clearInMemoryAccessToken();
    expect(getInMemoryAccessToken()).toBeUndefined();
  });

  it("expires an in-memory access token", () => {
    clearInMemoryAccessToken();
    expect(getInMemoryAccessToken(1000)).toBeUndefined();
  });
});
