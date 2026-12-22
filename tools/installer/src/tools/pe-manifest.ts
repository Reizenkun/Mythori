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

// Microsoft's "PE Format" names 96 as the loader's limit. A newer Windows loads more; of 4,505 real
// files none had more than 36.
const MAX_SECTIONS = 96;

// The resources are folders in three levels: by type, by name, by language.
const NAMED_COUNT_AT = 12;
const NUMBERED_COUNT_AT = 14;
const ENTRIES_AT = 16;
const ENTRY_SIZE = 8;
const FOLDER_BIT = 0x8000_0000;
const DATA_ENTRY_SIZE = 16;
const MANIFEST_TYPE = 24;
const MAX_MANIFEST_BYTES = 1_048_576;

// Stricter than Windows, which rounds both sizes up and reads zeros in the part of a section that
// the file does not hold. No real file tried needed either.
interface Section {
  address: number;
  /** The virtual size; the raw size when the virtual size is 0. */
  loadedSize: number;
  /** How much of the loaded size the file holds. */
  heldSize: number;
  rawOffset: number;
}

/** Where an address lies in the file, and how many bytes of its section the file holds from there. */
interface Place {
  offset: number;
  held: number;
}

interface ResourceEntry {
  id: number;
  isFolder: boolean;
  /** From the start of the resources. */
  offset: number;
}

function refusal(why: string, cause?: unknown): Error {
  return new Error(`not a program file: ${why}`, { cause });
}

// The same walk over the sections stands in pe-imports.ts: a change to one is a change to both.
function sectionsIn(file: Buffer, peHeader: number): Section[] {
  const table =
    peHeader + OPTIONAL_HEADER_AT + file.readUInt16LE(peHeader + OPTIONAL_HEADER_SIZE_AT);
  const count = file.readUInt16LE(peHeader + SECTION_COUNT_AT);
  if (count > MAX_SECTIONS) {
    throw refusal(`it has ${count} sections, and this reader takes no more than ${MAX_SECTIONS}`);
  }
  const sections: Section[] = [];
  for (let index = 0; index < count; index++) {
    const row = table + index * SECTION_ROW_SIZE;
    const virtualSize = file.readUInt32LE(row + VIRTUAL_SIZE_AT);
    const rawSize = file.readUInt32LE(row + RAW_SIZE_AT);
    const loadedSize = virtualSize === 0 ? rawSize : virtualSize;
    sections.push({
      address: file.readUInt32LE(row + VIRTUAL_ADDRESS_AT),
      loadedSize,
      heldSize: Math.min(loadedSize, rawSize),
      rawOffset: file.readUInt32LE(row + RAW_OFFSET_AT),
    });
  }
  return sections;
}

/** Where in the file lies what the loaded program has at the address. */
function placeOf(address: number, sections: readonly Section[]): Place {
  for (const section of sections) {
    const inside = address - section.address;
    if (inside < 0 || inside >= section.loadedSize) {
      continue;
    }
    if (inside >= section.heldSize) {
      throw refusal(
        `the address ${address} lies in a part of a section that the file does not hold`,
      );
    }
    return { offset: section.rawOffset + inside, held: section.heldSize - inside };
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

/** Where in the file a part of the resources begins; the file must hold all of it. */
function resourceOffset(root: Place, offset: number, size: number): number {
  if (offset + size > root.held) {
    throw refusal('its resources run past the part of their section that the file holds');
  }
  return root.offset + offset;
}

function entriesOf(file: Buffer, root: Place, folder: number): ResourceEntry[] {
  const header = resourceOffset(root, folder, ENTRIES_AT);
  const count =
    file.readUInt16LE(header + NAMED_COUNT_AT) + file.readUInt16LE(header + NUMBERED_COUNT_AT);
  const first = resourceOffset(root, folder + ENTRIES_AT, count * ENTRY_SIZE);
  const entries: ResourceEntry[] = [];
  for (let index = 0; index < count; index++) {
    const row = first + index * ENTRY_SIZE;
    const value = file.readUInt32LE(row + 4);
    const isFolder = value >= FOLDER_BIT;
    entries.push({
      id: file.readUInt32LE(row),
      isFolder,
      offset: isFolder ? value - FOLDER_BIT : value,
    });
  }
  return entries;
}

function firstEntryIn(file: Buffer, root: Place, parent: ResourceEntry): ResourceEntry {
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
  const sections = sectionsIn(file, peHeader);
  if (address === null) {
    return null;
  }
  const root = placeOf(address, sections);
  const type = entriesOf(file, root, 0).find(({ id }) => id === MANIFEST_TYPE);
  if (type === undefined) {
    return null;
  }
  const language = firstEntryIn(file, root, firstEntryIn(file, root, type));
  if (language.isFolder) {
    throw refusal('its manifest lies too deep in the resources');
  }
  const entry = resourceOffset(root, language.offset, DATA_ENTRY_SIZE);
  const size = file.readUInt32LE(entry + 4);
  if (size > MAX_MANIFEST_BYTES) {
    throw refusal(`its manifest has ${size} bytes`);
  }
  const { offset: start, held } = placeOf(file.readUInt32LE(entry), sections);
  if (size > held) {
    throw refusal('its manifest runs past the part of its section that the file holds');
  }
  // A section can claim more than the file has, and subarray would cut the text without a word.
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
