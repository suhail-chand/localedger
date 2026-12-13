export interface BaseRecord {
  id: string;
  updatedAt: string;
  deleted: boolean;
  deviceId?: string;
}

export function compareRecordVersions(
  left: BaseRecord,
  right: BaseRecord,
): number {
  if (left.updatedAt !== right.updatedAt) {
    return left.updatedAt > right.updatedAt ? 1 : -1;
  }

  const leftDevice = left.deviceId ?? "";
  const rightDevice = right.deviceId ?? "";
  if (leftDevice !== rightDevice) {
    return leftDevice > rightDevice ? 1 : -1;
  }

  if (left.deleted !== right.deleted) {
    return left.deleted ? 1 : -1;
  }

  const leftJson = JSON.stringify(left);
  const rightJson = JSON.stringify(right);
  if (leftJson !== rightJson) {
    return leftJson > rightJson ? 1 : -1;
  }
  return 0;
}

export function mergeRecords<T extends BaseRecord>(
  left: readonly T[],
  right: readonly T[],
): T[] {
  const merged = new Map<string, T>();

  for (const record of [...left, ...right]) {
    const current = merged.get(record.id);
    if (!current || compareRecordVersions(record, current) >= 0) {
      merged.set(record.id, record);
    }
  }

  return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id));
}
