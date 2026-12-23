/** Tags of the game a translation need not keep, as the project's adapter tells them. */
export interface Leavable {
  /** The line-break tokens of the windows that start a new row by themselves or by the app's layout. */
  lineBreaks: string[];
  /** The patterns (JavaScript regular expression sources) of the control tokens the layout drops. */
  dropped: string[];
}
