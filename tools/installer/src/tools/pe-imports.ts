import type { ProgramImports } from '../types/stage.ts';

// The places and sizes below are those of Microsoft's "PE Format". A place is counted from the
// start of the header or the row that holds it.
const DOS_SIGNATURE = 0x5a4d; // "MZ"
const PE_HEADER_OFFSET_AT = 0x3c;
const PE_SIGNATURE = 0x4550; // "PE" and two zero bytes
const SECTION_COUNT_AT = 6;
const OPTIONAL_HEADER_SIZE_AT = 20;
const OPTIONAL_HEADER_AT = 24;

// In the optional header of a 64-bit file.
const MAGIC_64_BIT = 0x20b;
const LINKER_MAJOR_AT = 2;
const LINKER_MINOR_AT = 3;
const DIRECTORY_COUNT_AT = 108;
const DIRECTORIES_AT = 112;
const DIRECTORY_SIZE = 8;

const SECTION_ROW_SIZE = 40;
const VIRTUAL_SIZE_AT = 8;
const VIRTUAL_ADDRESS_AT = 12;
const RAW_SIZE_AT = 16;
const RAW_OFFSET_AT = 20;

// Microsoft's "PE Format" names 96 as the loader's limit. A newer Windows loads more; of 4,505 real
// files none had more than 36.
const MAX_SECTIONS = 96;
const MAX_NAME_BYTES = 256;
const MAX_LIBRARY_ROWS = 4096;

/** A table that names libraries the file loads; a row whose name has the address 0 ends it. */
interface ImportTable {
  directory: number;
  rowSize: number;
  nameAddressAt: number;
}

const IMPORT_TABLES: readonly ImportTable[] = [
  { directory: 1, rowSize: 20, nameAddressAt: 12 },
  // Loaded at the first call into the library, so the machine must have it all the same.
  { directory: 13, rowSize: 32, nameAddressAt: 4 },
];

// Windows reads zeros in the part of a section that the file does not hold. This reader refuses a
// table or a name there instead: no real file tried needed it.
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

function refusal(why: string, cause?: unknown): Error {
  return new Error(`not a program file: ${why}`, { cause });
}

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

function nameAt(file: Buffer, { offset, held }: Place): string {
  const length = file.subarray(offset, offset + Math.min(held, MAX_NAME_BYTES + 1)).indexOf(0);
  if (length === -1) {
    const where =
      held <= MAX_NAME_BYTES
        ? 'in the part of its section that the file holds'
        : `within ${MAX_NAME_BYTES} bytes`;
    throw refusal(`the name at byte ${offset} has no end ${where}`);
  }
  return file.toString('latin1', offset, offset + length).toLowerCase();
}

/** The table's place in the file, or null when the file has none. */
function tablePlace(
  file: Buffer,
  optionalHeader: number,
  directory: number,
  sections: readonly Section[],
): Place | null {
  const directoryCount = file.readUInt32LE(optionalHeader + DIRECTORY_COUNT_AT);
  if (directory >= directoryCount) {
    return null;
  }
  const address = file.readUInt32LE(optionalHeader + DIRECTORIES_AT + directory * DIRECTORY_SIZE);
  return address === 0 ? null : placeOf(address, sections);
}

function libraryNames(
  file: Buffer,
  table: Place,
  { rowSize, nameAddressAt }: ImportTable,
  sections: readonly Section[],
): string[] {
  const names: string[] = [];
  for (let row = 0; ; row++) {
    if ((row + 1) * rowSize > table.held) {
      throw refusal('a table of libraries runs past the part of its section that the file holds');
    }
    const nameAddress = file.readUInt32LE(table.offset + row * rowSize + nameAddressAt);
    if (nameAddress === 0) {
      return names;
    }
    if (row === MAX_LIBRARY_ROWS) {
      throw refusal(`a table of libraries has more than ${MAX_LIBRARY_ROWS} rows`);
    }
    names.push(nameAt(file, placeOf(nameAddress, sections)));
  }
}

function readImports(file: Buffer): ProgramImports {
  if (file.readUInt16LE(0) !== DOS_SIGNATURE) {
    throw refusal('it does not begin with MZ');
  }
  const peHeader = file.readUInt32LE(PE_HEADER_OFFSET_AT);
  if (file.readUInt32LE(peHeader) !== PE_SIGNATURE) {
    throw refusal(`there is no PE signature at byte ${peHeader}`);
  }
  const optionalHeader = peHeader + OPTIONAL_HEADER_AT;
  if (file.readUInt16LE(optionalHeader) !== MAGIC_64_BIT) {
    throw refusal('not a 64-bit program file');
  }
  const sections = sectionsIn(file, peHeader);
  const imports = new Set<string>();
  for (const importTable of IMPORT_TABLES) {
    const table = tablePlace(file, optionalHeader, importTable.directory, sections);
    const names = table === null ? [] : libraryNames(file, table, importTable, sections);
    for (const name of names) {
      imports.add(name);
    }
  }
  return {
    linker: [
      file.readUInt8(optionalHeader + LINKER_MAJOR_AT),
      file.readUInt8(optionalHeader + LINKER_MINOR_AT),
    ],
    imports: [...imports],
  };
}

/**
 * The linker and the imported libraries of a 64-bit Windows program or library, from its bytes.
 * Anything else is refused, a 32-bit program too.
 */
export function peImports(bytes: Uint8Array): ProgramImports {
  try {
    return readImports(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  } catch (error) {
    // Buffer refuses a read past its end with it.
    if (error instanceof RangeError) {
      throw refusal('it ends before its headers or its tables do', error);
    }
    throw error;
  }
}
