const PE_HEADER = 0x40;
const OPTIONAL_HEADER = PE_HEADER + 24;
const DIRECTORIES = 16;
// The optional header of a 32-bit file is this much shorter before its directories.
const SHORTER_32_BIT = 16;
const DIRECTORY_TABLE = OPTIONAL_HEADER + 112;
const SECTION_TABLE = DIRECTORY_TABLE + 8 * DIRECTORIES;
const SECTION_ROW_SIZE = 40;
const SECTION_OFFSET = SECTION_TABLE + SECTION_ROW_SIZE;
// Far from the section's place in the file, so an address taken for an offset leads astray.
const SECTION_ADDRESS = 0x4000;

const IMPORT_ROW = { size: 20, nameAddressAt: 12 };
const DELAY_ROW = { size: 32, nameAddressAt: 4 };

const FOLDER_BIT = 0x8000_0000;
const RESOURCE_ENTRY_AT = 16;
/** A folder with one entry. */
const RESOURCE_FOLDER_SIZE = RESOURCE_ENTRY_AT + 8;
const RESOURCE_DATA = 3 * RESOURCE_FOLDER_SIZE;

/** Where a test finds what it breaks, in a 64-bit file. */
export const PE_PLACES = {
  signature: PE_HEADER,
  sectionCount: PE_HEADER + 6,
  sectionTable: SECTION_TABLE,
  sectionVirtualSize: SECTION_TABLE + 8,
  sectionRawSize: SECTION_TABLE + 16,
  importDirectory: DIRECTORY_TABLE + 8,
  importRowSize: IMPORT_ROW.size,
  resourceDirectory: DIRECTORY_TABLE + 2 * 8,
} as const;

/** The same for the manifest's resources, in a 64-bit file that holds nothing before them. */
export const RESOURCE_PLACES = {
  /** The count of entries in the topmost folder. */
  typeCount: SECTION_OFFSET + 14,
  nameCount: SECTION_OFFSET + RESOURCE_FOLDER_SIZE + 14,
  /** Where the entries of the second and the third folder point. */
  nameTarget: SECTION_OFFSET + RESOURCE_FOLDER_SIZE + RESOURCE_ENTRY_AT + 4,
  languageTarget: SECTION_OFFSET + 2 * RESOURCE_FOLDER_SIZE + RESOURCE_ENTRY_AT + 4,
  dataAddress: SECTION_OFFSET + RESOURCE_DATA,
  dataSize: SECTION_OFFSET + RESOURCE_DATA + 4,
} as const;

interface PeOptions {
  linker?: [number, number];
  imports?: string[];
  delayImports?: string[];
  /** A resource of the type below, in UTF-8. */
  manifest?: string;
  /** 24 is the type of a manifest. */
  manifestType?: number;
  bits?: 32 | 64;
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

/** The resource below one folder for its type, one for its name and one for its language. */
function resources(text: string, type: number, address: number): Buffer {
  const head = Buffer.alloc(RESOURCE_DATA + 16);
  const targets = [
    RESOURCE_FOLDER_SIZE + FOLDER_BIT,
    2 * RESOURCE_FOLDER_SIZE + FOLDER_BIT,
    RESOURCE_DATA,
  ];
  for (const [level, target] of targets.entries()) {
    const folder = level * RESOURCE_FOLDER_SIZE;
    head.writeUInt16LE(1, folder + 14);
    head.writeUInt32LE(level === 0 ? type : 1, folder + RESOURCE_ENTRY_AT);
    head.writeUInt32LE(target, folder + RESOURCE_ENTRY_AT + 4);
  }
  const content = Buffer.from(text, 'utf8');
  head.writeUInt32LE(address + head.length, RESOURCE_DATA);
  head.writeUInt32LE(content.length, RESOURCE_DATA + 4);
  return Buffer.concat([head, content]);
}

/**
 * A program file, 64-bit unless told otherwise, with nothing but its headers and one section, which
 * holds the resources, the delay-loaded table, its names, the imported names and their table, in
 * this order: without its last bytes a file with delay-loaded names alone has a name with no end,
 * and one with imports alone a table with no end.
 */
export function peFile(options: PeOptions = {}): Uint8Array {
  const { linker = [14, 44], imports, delayImports, manifest, bits = 64 } = options;
  const { magic = bits === 32 ? 0x10b : 0x20b, emptySectionsBefore = 0 } = options;
  const directoryTable = DIRECTORY_TABLE - (bits === 32 ? SHORTER_32_BIT : 0);
  const sectionTable = directoryTable + 8 * DIRECTORIES;
  const sectionRow = sectionTable + emptySectionsBefore * SECTION_ROW_SIZE;
  const sectionOffset = sectionRow + SECTION_ROW_SIZE;
  const headers = Buffer.alloc(sectionOffset);
  headers.write('MZ', 0, 'latin1');
  headers.writeUInt32LE(PE_HEADER, 0x3c);
  headers.write('PE\0\0', PE_HEADER, 'latin1');
  headers.writeUInt16LE(emptySectionsBefore + 1, PE_HEADER + 6);
  headers.writeUInt16LE(sectionTable - OPTIONAL_HEADER, PE_HEADER + 20);
  headers.writeUInt16LE(magic, OPTIONAL_HEADER);
  headers.writeUInt8(linker[0], OPTIONAL_HEADER + 2);
  headers.writeUInt8(linker[1], OPTIONAL_HEADER + 3);
  headers.writeUInt32LE(options.directories ?? DIRECTORIES, directoryTable - 4);

  const parts: Buffer[] = [];
  let address = SECTION_ADDRESS;
  if (manifest !== undefined) {
    const resource = resources(manifest, options.manifestType ?? 24, address);
    headers.writeUInt32LE(address, directoryTable + 2 * 8);
    parts.push(resource);
    address += resource.length;
  }
  if (delayImports !== undefined) {
    const tableSize = DELAY_ROW.size * (delayImports.length + 1);
    const delayed = namesAndTable(delayImports, DELAY_ROW, address + tableSize);
    headers.writeUInt32LE(address, directoryTable + 13 * 8);
    parts.push(delayed.table, delayed.names);
    address += delayed.table.length + delayed.names.length;
  }
  if (imports !== undefined) {
    const imported = namesAndTable(imports, IMPORT_ROW, address);
    headers.writeUInt32LE(address + imported.names.length, directoryTable + 8);
    parts.push(imported.names, imported.table);
  }

  const section = Buffer.concat(parts);
  headers.writeUInt32LE(section.length, sectionRow + 8);
  headers.writeUInt32LE(SECTION_ADDRESS, sectionRow + 12);
  headers.writeUInt32LE(section.length, sectionRow + 16);
  headers.writeUInt32LE(sectionOffset, sectionRow + 20);
  return new Uint8Array(Buffer.concat([headers, section]));
}
