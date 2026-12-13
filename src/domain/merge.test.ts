import { describe, expect, it } from "vitest";

import { mergeRecords } from "@/domain/merge";

const base = (overrides: {
  name?: string;
  updatedAt?: string;
  deleted?: boolean;
  deviceId?: string;
}) => ({
  id: "00010203-0405-4607-8809-0a0b0c0d0e0f",
  updatedAt: overrides.updatedAt ?? "2026-11-26T12:00:00.000Z",
  deleted: overrides.deleted ?? false,
  deviceId: overrides.deviceId,
  name: overrides.name ?? "Wallet",
});

describe("mergeRecords", () => {
  it("keeps two devices' different records", () => {
    const left = { ...base({ name: "Wallet" }), id: "10000000-0000-4000-8000-000000000001" };
    const right = { ...base({ name: "Bank" }), id: "10000000-0000-4000-8000-000000000002" };
    expect(mergeRecords([left], [right])).toEqual(
      [left, right].sort((a, b) => a.id.localeCompare(b.id)),
    );
  });

  it("uses newest updatedAt for the same record", () => {
    const older = base({ name: "Old", updatedAt: "2026-11-26T11:00:00.000Z" });
    const newer = base({ name: "New", updatedAt: "2026-11-26T12:00:00.000Z" });
    expect(mergeRecords([older], [newer])[0]?.name).toBe("New");
  });

  it("breaks timestamp ties by lexicographic deviceId", () => {
    const deviceA = base({ name: "A", deviceId: "device-a" });
    const deviceZ = base({ name: "Z", deviceId: "device-z" });
    expect(mergeRecords([deviceA], [deviceZ])[0]?.name).toBe("Z");
  });

  it("propagates a tombstone on a tie", () => {
    const live = base({ name: "Live", deviceId: "device-a" });
    const tombstone = base({
      name: "Live",
      deviceId: "device-a",
      deleted: true,
    });
    expect(mergeRecords([live], [tombstone])[0]?.deleted).toBe(true);
  });

  it("is commutative, associative, and idempotent", () => {
    const a = base({ name: "A", deviceId: "device-a" });
    const b = base({ name: "B", deviceId: "device-b" });
    const ab = mergeRecords([a], [b]);
    expect(mergeRecords([b], [a])).toEqual(ab);
    expect(mergeRecords(ab, ab)).toEqual(ab);
    expect(mergeRecords([a], mergeRecords([b], [a]))).toEqual(ab);
  });

  it("never resurrects an older live record", () => {
    const tombstone = base({
      updatedAt: "2026-11-26T12:00:00.000Z",
      deleted: true,
    });
    const olderLive = base({
      updatedAt: "2026-11-26T11:00:00.000Z",
      deleted: false,
    });
    expect(mergeRecords([olderLive], [tombstone])[0]?.deleted).toBe(true);
  });
});
