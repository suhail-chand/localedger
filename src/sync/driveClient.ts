import {
  AuthError,
  CorruptDataError,
  ConflictError,
  NetworkError,
  QuotaError,
  type SyncManifest,
} from "@/sync/syncTypes";

interface DriveFile {
  id: string;
  name?: string;
  headRevisionId?: string;
  modifiedTime?: string;
}

interface DriveFileList {
  files?: DriveFile[];
}

export interface DriveClientOptions {
  fetchImpl?: typeof fetch;
  apiBaseUrl?: string;
  uploadBaseUrl?: string;
}

export class GoogleDriveClient {
  private readonly accessToken: string;
  private readonly fetchImpl: typeof fetch;
  private readonly apiBaseUrl: string;
  private readonly uploadBaseUrl: string;

  constructor(accessToken: string, options: DriveClientOptions = {}) {
    this.accessToken = accessToken;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.apiBaseUrl =
      options.apiBaseUrl ?? "https://www.googleapis.com/drive/v3";
    this.uploadBaseUrl =
      options.uploadBaseUrl ?? "https://www.googleapis.com/upload/drive/v3";
  }

  private async request(
    url: string,
    init: RequestInit = {},
  ): Promise<Response> {
    try {
      const response = await this.fetchImpl(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          ...init.headers,
        },
      });
      if (response.ok) {
        return response;
      }
      if (response.status === 401) {
        throw new AuthError();
      }
      if (response.status === 429) {
        throw new QuotaError();
      }
      if (response.status === 409 || response.status === 412) {
        throw new ConflictError();
      }
      if (response.status === 403) {
        let body = "";
        try {
          body = await response.text();
        } catch {
          body = "";
        }
        if (/quota|rate.?limit/i.test(body)) {
          throw new QuotaError();
        }
        throw new AuthError("Google Drive access was denied");
      }
      throw new NetworkError(`Google Drive returned HTTP ${response.status}`);
    } catch (caught) {
      if (
        caught instanceof AuthError ||
        caught instanceof QuotaError ||
        caught instanceof ConflictError ||
        caught instanceof NetworkError
      ) {
        throw caught;
      }
      throw new NetworkError("Could not reach Google Drive");
    }
  }

  private escapeQueryValue(value: string): string {
    return value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
  }

  private async findFile(name: string): Promise<DriveFile | undefined> {
    const query = `name='${this.escapeQueryValue(name)}' and trashed=false`;
    const url = new URL(`${this.apiBaseUrl}/files`);
    url.searchParams.set("spaces", "appDataFolder");
    url.searchParams.set("q", query);
    url.searchParams.set(
      "fields",
      "files(id,name,headRevisionId,modifiedTime)",
    );
    url.searchParams.set("pageSize", "10");

    const response = await this.request(url.toString());
    const data = (await response.json()) as DriveFileList;
    return data.files?.find((file) => file.name === name);
  }

  async getManifest(): Promise<SyncManifest | undefined> {
    const file = await this.findFile("manifest.json");
    if (!file) {
      return undefined;
    }
    const content = await this.getFileContent(file);
    try {
      return JSON.parse(content) as SyncManifest;
    } catch {
      throw new CorruptDataError("The Drive manifest is invalid");
    }
  }

  private async getFileContent(file: DriveFile): Promise<string> {
    const url = new URL(`${this.apiBaseUrl}/files/${encodeURIComponent(file.id)}`);
    url.searchParams.set("alt", "media");
    const response = await this.request(url.toString());
    return response.text();
  }

  async getFile(
    name: string,
  ): Promise<{ content: string } | undefined> {
    const file = await this.findFile(name);
    if (!file) {
      return undefined;
    }
    return { content: await this.getFileContent(file) };
  }

  private async uploadFile(
    file: DriveFile | undefined,
    name: string,
    content: string,
  ): Promise<{ revision: string; updatedAt: string }> {
    const metadata = file
      ? { name }
      : { name, parents: ["appDataFolder"], mimeType: "application/json" };
    const boundary = `localedger-${globalThis.crypto.randomUUID()}`;
    const body =
      `--${boundary}\r\n` +
      "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
      `${content}\r\n` +
      `--${boundary}--`;

    const method = file ? "PATCH" : "POST";
    const path = file
      ? `/files/${encodeURIComponent(file.id)}`
      : "/files";
    const url = new URL(`${this.uploadBaseUrl}${path}`);
    url.searchParams.set("uploadType", "multipart");
    url.searchParams.set(
      "fields",
      "id,headRevisionId,modifiedTime",
    );
    const response = await this.request(url.toString(), {
      method,
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
    const uploaded = (await response.json()) as DriveFile;
    return {
      revision: uploaded.headRevisionId ?? uploaded.id,
      updatedAt: uploaded.modifiedTime ?? new Date().toISOString(),
    };
  }

  async putFile(
    name: string,
    content: string,
  ): Promise<{ revision: string; updatedAt: string }> {
    const file = await this.findFile(name);
    return this.uploadFile(file, name, content);
  }

  async putManifest(manifest: SyncManifest): Promise<void> {
    await this.putFile("manifest.json", JSON.stringify(manifest));
  }
}
