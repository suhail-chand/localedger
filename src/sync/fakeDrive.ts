import { AuthError, NetworkError, QuotaError, type SyncManifest } from "@/sync/syncTypes";

export interface FakeDriveFile {
  id: string;
  revision: string;
  content: string;
  updatedAt: string;
}

export interface FakeDriveOptions {
  now?: () => Date;
  offline?: boolean;
  tokenExpired?: boolean;
  failNextUpload?: boolean;
  corruptFileNames?: ReadonlySet<string>;
  quotaExceeded?: boolean;
}

export class FakeDrive {
  readonly files = new Map<string, FakeDriveFile>();
  manifest: SyncManifest | undefined;
  options: FakeDriveOptions;

  constructor(options: FakeDriveOptions = {}) {
    this.options = options;
  }

  setOptions(options: Partial<FakeDriveOptions>): void {
    this.options = { ...this.options, ...options };
  }

  private ensureAvailable(): void {
    if (this.options.offline) {
      throw new NetworkError("The device is offline");
    }
    if (this.options.tokenExpired) {
      throw new AuthError();
    }
  }

  private revision(name: string): string {
    const current = this.files.get(name);
    return String((Number(current?.revision ?? "0") || 0) + 1);
  }

  private now(): string {
    return (this.options.now ?? (() => new Date()))().toISOString();
  }

  async getManifest(): Promise<SyncManifest | undefined> {
    this.ensureAvailable();
    return this.manifest ? structuredClone(this.manifest) : undefined;
  }

  async getFile(name: string): Promise<FakeDriveFile | undefined> {
    this.ensureAvailable();
    const file = this.files.get(name);
    return file ? structuredClone(file) : undefined;
  }

  async putFile(name: string, content: string): Promise<FakeDriveFile> {
    this.ensureAvailable();
    if (this.options.quotaExceeded) {
      throw new QuotaError();
    }
    if (this.options.failNextUpload) {
      this.options = { ...this.options, failNextUpload: false };
      throw new NetworkError("Upload failed before completion");
    }

    const current = this.files.get(name);
    const file: FakeDriveFile = {
      id: current?.id ?? `fake-${name}`,
      revision: this.revision(name),
      content: this.options.corruptFileNames?.has(name)
        ? "{ invalid json"
        : content,
      updatedAt: this.now(),
    };
    this.files.set(name, file);
    return structuredClone(file);
  }

  async putManifest(manifest: SyncManifest): Promise<void> {
    this.ensureAvailable();
    if (this.options.failNextUpload) {
      this.options = { ...this.options, failNextUpload: false };
      throw new NetworkError("Manifest upload failed");
    }
    this.manifest = structuredClone(manifest);
  }

  async simulateRemoteEdit(name: string, content: string): Promise<void> {
    await this.putFile(name, content);
  }
}
