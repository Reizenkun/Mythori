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

interface Section {
  address: number;
  size: number;
  rawOffset: number;
}

function refusal(why: string, cause?: unknown): Error {
  return new Error(`not a program file: ${why}`, { cause });
}

function sectionsIn(file: Buffer, peHeader: number): Section[] {
  const table =
    peHeader + OPTIONAL_HEADER_AT + file.readUInt16LE(peHeader + OPTIONAL_HEADER_SIZE_AT);
  const count = file.readUInt16LE(peHeader + SECTION_COUNT_AT);
  const sections: Section[] = [];
  for (let index = 0; index < count; index++) {
    const row = table + index * SECTION_ROW_SIZE;
    const virtualSize = file.readUInt32LE(row + VIRTUAL_SIZE_AT);
    const rawSize = file.readUInt32LE(row + RAW_SIZE_AT);
    sections.push({
      address: file.readUInt32LE(row + VIRTUAL_ADDRESS_AT),
      size: Math.max(virtualSize, rawSize),
      rawOffset: file.readUInt32LE(row + RAW_OFFSET_AT),
    });
  }
  return sections;
}

/** Where in the file lies what the loaded program has at the address. */
function fileOffsetOf(address: number, sections: readonly Section[]): number {
  for (const section of sections) {
    const isInside = section.address <= address && address < section.address + section.size;
    if (isInside) {
      return address - section.address + section.rawOffset;
    }
  }
  throw refusal(`the address ${address} lies in no section`);
}

function nameAt(file: Buffer, offset: number): string {
  const end = file.indexOf(0, offset);
  if (end === -1) {
    throw refusal(`the name at byte ${offset} has no end`);
  }
  return file.toString('latin1', offset, end).toLowerCase();
}

/** The table's place in the file, or null when the file has none. */
function tableOffset(
  file: Buffer,
  optionalHeader: number,
  directory: number,
  sections: readonly Section[],
): number | null {
  const directoryCount = file.readUInt32LE(optionalHeader + DIRECTORY_COUNT_AT);
  if (directory >= directoryCount) {
    return null;
  }
  const address = file.readUInt32LE(optionalHeader + DIRECTORIES_AT + directory * DIRECTORY_SIZE);
  return address === 0 ? null : fileOffsetOf(address, sections);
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
  for (const { directory, rowSize, nameAddressAt } of IMPORT_TABLES) {
    let row = tableOffset(file, optionalHeader, directory, sections);
    while (row !== null) {
      const nameAddress = file.readUInt32LE(row + nameAddressAt);
      if (nameAddress === 0) {
        break;
      }
      imports.add(nameAt(file, fileOffsetOf(nameAddress, sections)));
      row += rowSize;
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
