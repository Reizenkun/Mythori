import { createHash } from 'node:crypto';

const UUID_BYTES = 16;
const VERSION_BYTE = 6;
const VARIANT_BYTE = 8;

/**
 * The id of an imported row, computed from what named the row where it came from, so that a later
 * import finds the row again: one workspace, one project's mark, one kind of row and one old key
 * always give one id. A UUID of version 8, the version kept for ids a program computes its own way.
 * Another way of computing would lose every row imported before it.
 */
export function importedId(
  workspaceId: string,
  mark: string,
  kind: string,
  oldKey: string,
): string {
  // As a list in JSON, so that a character moved from one of the four to the next gives another id.
  const named = JSON.stringify([workspaceId, mark, kind, oldKey]);
  const bytes = createHash('sha256').update(named).digest().subarray(0, UUID_BYTES);
  // The four high bits hold the version, 8.
  bytes.writeUInt8((bytes.readUInt8(VERSION_BYTE) & 0x0f) | 0x80, VERSION_BYTE);
  // The two high bits hold the variant, binary 10.
  bytes.writeUInt8((bytes.readUInt8(VARIANT_BYTE) & 0x3f) | 0x80, VARIANT_BYTE);
  const digits = bytes.toString('hex');
  return [
    digits.slice(0, 8),
    digits.slice(8, 12),
    digits.slice(12, 16),
    digits.slice(16, 20),
    digits.slice(20),
  ].join('-');
}
