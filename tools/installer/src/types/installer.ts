import type { StageReport } from './stage.ts';

/** A fault that a check of the setup file found. */
export interface Finding {
  /** The rule that is broken, one short name for each rule. */
  what: string;
  /** Where and how, in words for the person who reads the report. */
  detail: string;
}

/** What the script's check is given. Every folder and file is a full path that begins with a drive. */
export interface ScriptEvidence {
  /** The script the bundler generated. */
  scriptText: string;
  /** The folder that script lies in: the bundler writes its language files there. */
  scriptFolder: string;
  /** The repository's template, which checkTemplate has passed. */
  templateText: string;
  stage: StageReport;
  /** The folder the stage was built in. */
  stageFolder: string;
  /** The program the build made, which the setup installs as the program itself. */
  programFile: string;
}
