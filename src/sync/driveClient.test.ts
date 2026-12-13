import { describe, expect, it, vi } from "vitest";

import { GoogleDriveClient } from "@/sync/driveClient";
import { AuthError, QuotaError } from "@/sync/syncTypes";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("GoogleDriveClient", () => {
  it("uses appDataFolder for file searches and creates hidden-folder files", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ files: [] }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: "drive-accounts",
          headRevisionId: "4",
          modifiedTime: "2026-11-26T12:00:00.000Z",
        }),
      );
    const client = new GoogleDriveClient("token", {
      fetchImpl,
      apiBaseUrl: "https://example.test/drive/v3",
      uploadBaseUrl: "https://example.test/upload/drive/v3",
    });

    await client.putFile("accounts.json", '{"records":[]}');

    const searchUrl = String(fetchImpl.mock.calls[0]?.[0]);
    expect(searchUrl).toContain("spaces=appDataFolder");
    expect(searchUrl).toContain("name");
    expect(searchUrl).not.toContain("includeItemsFromAllDrives");

    const uploadInit = fetchImpl.mock.calls[1]?.[1];
    expect(String(uploadInit?.body)).toContain("appDataFolder");
  });

  it("maps auth and quota responses to typed errors", async () => {
    const authClient = new GoogleDriveClient("expired", {
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, 401)),
    });
    await expect(authClient.getManifest()).rejects.toBeInstanceOf(AuthError);

    const quotaClient = new GoogleDriveClient("token", {
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, 429)),
    });
    await expect(quotaClient.getManifest()).rejects.toBeInstanceOf(QuotaError);
  });
});
