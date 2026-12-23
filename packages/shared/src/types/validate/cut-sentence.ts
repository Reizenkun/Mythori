/** A line of a cut sentence: what the source says and what the translation says. */
export interface CutRow {
  source: string;
  text: string;
}

export type CutDefect = 'closed' | 'repeated' | 'ellipsis' | 'doubled' | 'out_of_step';
