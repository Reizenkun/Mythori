const PE_HEADER = 0x40;
const OPTIONAL_HEADER = PE_HEADER + 24;
const DIRECTORIES = 16;
const OPTIONAL_HEADER_SIZE = 112 + 8 * DIRECTORIES;
const SECTION_TABLE = OPTIONAL_HEADER + OPTIONAL_HEADER_SIZE;
const SECTION_ROW_SIZE = 40;
// Far from the section's place in the file, so an address taken for an offset leads astray.
const SECTION_ADDRESS = 0x4000;

const IMPORT_ROW = { size: 20, nameAddressAt: 12 };
const DELAY_ROW = { size: 32, nameAddressAt: 4 };

/** Where a test finds what it breaks. */
export const PE_PLACES = {
  signature: PE_HEADER,
  sectionCount: PE_HEADER + 6,
  sectionTable: SECTION_TABLE,
  sectionVirtualSize: SECTION_TABLE + 8,
  sectionRawSize: SECTION_TABLE + 16,
  importDirectory: OPTIONAL_HEADER + 112 + 8,
  importRowSize: IMPORT_ROW.size,
} as const;

interface PeOptions {
  linker?: [number, number];
  imports?: string[];
  delayImports?: string[];
  magic?: number;
  /** How many data directories the header says it has. */
  directories?: number;
  /** How many section rows of zeros stand before the real one. */
  emptySectionsBefore?: number;
}

function namesAndTable(
  names: readonly string[],
  row: typeof IMPORT_ROW,
  address: number,
): { names: Buffer; table: Buffer } {
  const table = Buffer.alloc(row.size * (names.length + 1));
  const texts: Buffer[] = [];
  let nameAddress = address;
  for (const [index, name] of names.entries()) {
    const text = Buffer.from(`${name}\0`, 'latin1');
    table.writeUInt32LE(nameAddress, index * row.size + row.nameAddressAt);
    texts.push(text);
    nameAddress += text.length;
  }
  return { names: Buffer.concat(texts), table };
}

/**
 * A 64-bit program file with nothing but its headers and one section, which holds the delay-loaded
 * table, its names, the imported names and their table, in this order: without its last bytes a
 * file with delay-loaded names alone has a name with no end, and one with imports alone a table
 * with no end.
 */
export function peFile(options: PeOptions = {}): Uint8Array {
  const {
    linker = [14, 44],
    imports,
    delayImports,
    magic = 0x20b,
    emptySectionsBefore = 0,
  } = options;
  const sectionRow = SECTION_TABLE + emptySectionsBefore * SECTION_ROW_SIZE;
  const sectionOffset = sectionRow + SECTION_ROW_SIZE;
  const headers = Buffer.alloc(sectionOffset);
  headers.write('MZ', 0, 'latin1');
  headers.writeUInt32LE(PE_HEADER, 0x3c);
  headers.write('PE\0\0', PE_HEADER, 'latin1');
  headers.writeUInt16LE(emptySectionsBefore + 1, PE_HEADER + 6);
  headers.writeUInt16LE(OPTIONAL_HEADER_SIZE, PE_HEADER + 20);
  headers.writeUInt16LE(magic, OPTIONAL_HEADER);
  headers.writeUInt8(linker[0], OPTIONAL_HEADER + 2);
  headers.writeUInt8(linker[1], OPTIONAL_HEADER + 3);
  headers.writeUInt32LE(options.directories ?? DIRECTORIES, OPTIONAL_HEADER + 108);

  const parts: Buffer[] = [];
  let address = SECTION_ADDRESS;
  if (delayImports !== undefined) {
    const tableSize = DELAY_ROW.size * (delayImports.length + 1);
    const delayed = namesAndTable(delayImports, DELAY_ROW, address + tableSize);
    headers.writeUInt32LE(address, OPTIONAL_HEADER + 112 + 13 * 8);
    parts.push(delayed.table, delayed.names);
    address += delayed.table.length + delayed.names.length;
  }
  if (imports !== undefined) {
    const imported = namesAndTable(imports, IMPORT_ROW, address);
    headers.writeUInt32LE(address + imported.names.length, OPTIONAL_HEADER + 112 + 8);
    parts.push(imported.names, imported.table);
  }

  const section = Buffer.concat(parts);
  headers.writeUInt32LE(section.length, sectionRow + 8);
  headers.writeUInt32LE(SECTION_ADDRESS, sectionRow + 12);
  headers.writeUInt32LE(section.length, sectionRow + 16);
  headers.writeUInt32LE(sectionOffset, sectionRow + 20);
  return new Uint8Array(Buffer.concat([headers, section]));
}
