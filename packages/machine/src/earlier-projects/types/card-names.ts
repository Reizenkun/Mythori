/** A character whose name the translation keeps: its id, as the original names it, and the name on its card. */
export interface CardName {
  id: string;
  name: string;
}

/** What is read of a glossary's term to put the cards' names into it. */
export interface GlossaryTerm {
  source: string;
  target: string;
  /** The forms a person said not to write. */
  forbidden: string[];
}
