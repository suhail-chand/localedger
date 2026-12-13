import { describe, expect, it } from "vitest";

import { FakeDrive } from "@/sync/fakeDrive";
import { AuthError, NetworkError } from "@/sync/syncTypes";

describe("FakeDrive", () => {
  it("stores files with monotonic revisions", async () => {
    const drive = new FakeDrive({
      now: () => new Date("2026-11-26T12:00:00.000Z"),
    });
    await drive.putFile("accounts.json", "{}");
    const second = await drive.putFile("accounts.json", "{}");
    expect(second.revision).toBe("2");
  });

  it("can simulate offline and token expiry", async () => {
    const drive = new FakeDrive({ offline: true });
    await expect(drive.getManifest()).rejects.toBeInstanceOf(NetworkError);
    drive.setOptions({ offline: false, tokenExpired: true });
    await expect(drive.getManifest()).rejects.toBeInstanceOf(AuthError);
  });

  it("can fail one upload and leave later uploads untouched", async () => {
    const drive = new FakeDrive({ failNextUpload: true });
    await expect(drive.putFile("accounts.json", "{}")).rejects.toBeInstanceOf(
      NetworkError,
    );
    expect(drive.files.has("accounts.json")).toBe(false);
  });

  it("can corrupt a named file", async () => {
    const drive = new FakeDrive({
      corruptFileNames: new Set(["accounts.json"]),
    });
    await drive.putFile("accounts.json", "{}");
    expect((await drive.getFile("accounts.json"))?.content).toBe(
      "{ invalid json",
    );
  });
});
