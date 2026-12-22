/** A fault that a check of the setup file found. */
export interface Finding {
  /** The rule that is broken, one short name for each rule. */
  what: string;
  /** Where and how, in words for the person who reads the report. */
  detail: string;
}
