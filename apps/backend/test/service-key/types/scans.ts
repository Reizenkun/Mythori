export interface RowsRead {
  /** Each table as `schema.table`, with how many rows it held. */
  tables: { name: string; rows: number }[];
  /** Every row as the text of its JSON, one a line. */
  text: string;
}

export interface FilesRead {
  files: number;
  bytes: number;
  /** Every needle in every file that holds it, once a file. */
  hits: { file: string; needle: string }[];
}
