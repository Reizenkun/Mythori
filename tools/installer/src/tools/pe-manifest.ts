// The places and sizes below are those of Microsoft's "PE Format". A place is counted from the
// start of the header, the folder or the row that holds it.
const DOS_SIGNATURE = 0x5a4d; // "MZ"
const PE_HEADER_OFFSET_AT = 0x3c;
const PE_SIGNATURE = 0x4550; // "PE" and two zero bytes
const SECTION_COUNT_AT = 6;
const OPTIONAL_HEADER_SIZE_AT = 20;
const OPTIONAL_HEADER_AT = 24;

// The table of directories in the optional header, by the header's magic: a setup file is a
// 32-bit program. The count of the directories stands just before them.
const DIRECTORIES_AT: ReadonlyMap<number, number> = new Map([
  [0x10b, 96],
  [0x20b, 112],
]);
const DIRECTORY_COUNT_SIZE = 4;
const DIRECTORY_SIZE = 8;
const RESOURCE_DIRECTORY = 2;

const SECTION_ROW_SIZE = 40;
const VIRTUAL_SIZE_AT = 8;
const VIRTUAL_ADDRESS_AT = 12;
const RAW_SIZE_AT = 16;
const RAW_OFFSET_AT = 20;

// The resources are folders in three levels: by type, by name, by language.
const NAMED_COUNT_AT = 12;
const NUMBERED_COUNT_AT = 14;
const ENTRIES_AT = 16;
const ENTRY_SIZE = 8;
const FOLDER_BIT = 0x8000_0000;
const MANIFEST_TYPE = 24;
const MAX_MANIFEST_BYTES = 1_048_576;

interface ResourceEntry {
  id: number;
  isFolder: boolean;
  /** From the start of the file. */
  offset: number;
}

function refusal(why: string, cause?: unknown): Error {
  return new Error(`not a program file: ${why}`, { cause });
}

/** Where in the file lies what the loaded program has at the address. */
function fileOffsetOf(file: Buffer, peHeader: number, address: number): number {
  const optionalHeaderSize = file.readUInt16LE(peHeader + OPTIONAL_HEADER_SIZE_AT);
  const table = peHeader + OPTIONAL_HEADER_AT + optionalHeaderSize;
  const count = file.readUInt16LE(peHeader + SECTION_COUNT_AT);
  for (let index = 0; index < count; index++) {
    const row = table + index * SECTION_ROW_SIZE;
    const start = file.readUInt32LE(row + VIRTUAL_ADDRESS_AT);
    const virtualSize = file.readUInt32LE(row + VIRTUAL_SIZE_AT);
    const size = Math.max(virtualSize, file.readUInt32LE(row + RAW_SIZE_AT));
    if (start <= address && address < start + size) {
      return address - start + file.readUInt32LE(row + RAW_OFFSET_AT);
    }
  }
  throw refusal(`the address ${address} lies in no section`);
}

/** The address of the resources, or null when the file has none. */
function resourceAddress(file: Buffer, peHeader: number): number | null {
  const optionalHeader = peHeader + OPTIONAL_HEADER_AT;
  const magic = file.readUInt16LE(optionalHeader);
  const directoriesAt = DIRECTORIES_AT.get(magic);
  if (directoriesAt === undefined) {
    throw refusal(`its optional header has the unknown magic ${magic}`);
  }
  const directories = optionalHeader + directoriesAt;
  if (file.readUInt32LE(directories - DIRECTORY_COUNT_SIZE) <= RESOURCE_DIRECTORY) {
    return null;
  }
  const address = file.readUInt32LE(directories + RESOURCE_DIRECTORY * DIRECTORY_SIZE);
  return address === 0 ? null : address;
}

function entriesOf(file: Buffer, root: number, folder: number): ResourceEntry[] {
  const count =
    file.readUInt16LE(folder + NAMED_COUNT_AT) + file.readUInt16LE(folder + NUMBERED_COUNT_AT);
  const entries: ResourceEntry[] = [];
  for (let index = 0; index < count; index++) {
    const row = folder + ENTRIES_AT + index * ENTRY_SIZE;
    const value = file.readUInt32LE(row + 4);
    const isFolder = value >= FOLDER_BIT;
    entries.push({
      id: file.readUInt32LE(row),
      isFolder,
      offset: root + (isFolder ? value - FOLDER_BIT : value),
    });
  }
  return entries;
}

function firstEntryIn(file: Buffer, root: number, parent: ResourceEntry): ResourceEntry {
  if (!parent.isFolder) {
    throw refusal('its manifest lies too high in the resources');
  }
  const [entry] = entriesOf(file, root, parent.offset);
  if (entry === undefined) {
    throw refusal('a folder of its manifest is empty');
  }
  return entry;
}

function readManifest(file: Buffer): string | null {
  if (file.readUInt16LE(0) !== DOS_SIGNATURE) {
    throw refusal('it does not begin with MZ');
  }
  const peHeader = file.readUInt32LE(PE_HEADER_OFFSET_AT);
  if (file.readUInt32LE(peHeader) !== PE_SIGNATURE) {
    throw refusal(`there is no PE signature at byte ${peHeader}`);
  }
  const address = resourceAddress(file, peHeader);
  if (address === null) {
    return null;
  }
  const root = fileOffsetOf(file, peHeader, address);
  const type = entriesOf(file, root, root).find(({ id }) => id === MANIFEST_TYPE);
  if (type === undefined) {
    return null;
  }
  const language = firstEntryIn(file, root, firstEntryIn(file, root, type));
  if (language.isFolder) {
    throw refusal('its manifest lies too deep in the resources');
  }
  const size = file.readUInt32LE(language.offset + 4);
  if (size > MAX_MANIFEST_BYTES) {
    throw refusal(`its manifest has ${size} bytes`);
  }
  const start = fileOffsetOf(file, peHeader, file.readUInt32LE(language.offset));
  if (start + size > file.length) {
    throw refusal('it ends before its manifest does');
  }
  // The decoder drops a byte order mark.
  return new TextDecoder().decode(file.subarray(start, start + size));
}

/**
 * The application manifest of a Windows program or library, 32-bit or 64-bit, from its bytes;
 * null when it has none. Of several the first is taken.
 */
export function peManifest(bytes: Uint8Array): string | null {
  try {
    return readManifest(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  } catch (error) {
    // Buffer refuses a read past its end with it.
    if (error instanceof RangeError) {
      throw refusal('it ends before its headers or its resources do', error);
    }
    throw error;
  }
}
