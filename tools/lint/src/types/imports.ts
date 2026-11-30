export interface ImportSpecifier {
  /** As written, except that a path of a form read against the file begins with './'. */
  specifier: string;
  line: number;
}
