import type { ChangedBy, ProjectKind } from '@mythori/shared/types/projects.ts';
import type { NewLine } from '../../lines/index.ts';

/** A translation the line had: a model's when nothing else is said. */
export interface TestVersion {
  text: string | null;
  changedBy?: ChangedBy;
}

/** A line of the test's own, with what a test does not say filled in. */
export interface TestLine {
  /** `line 1`, `line 2` and so on in its scene when left out. */
  source?: string;
  kind?: NewLine['kind'];
  /** Nobody speaks the line when left out. */
  speaker?: string;
  speakerDisplay?: string;
  notTranslatedReason?: string;
  /** In the order they were made; none when left out. */
  versions?: readonly TestVersion[];
}

export interface TestShape {
  /** An unpacked game when left out. */
  kind?: ProjectKind;
  /** The lines of each scene. */
  scenes: readonly (readonly TestLine[])[];
  /** The one language the project is translated into; Korean when left out. */
  language?: string;
}

export interface TestScene {
  id: string;
  key: string;
  /** In their order. */
  lineIds: string[];
}

export interface TestProject {
  id: string;
  language: string;
  scenes: TestScene[];
}
