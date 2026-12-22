import type { StageReport, TreeEntry } from './stage.ts';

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

/** What a finished build left to read. */
export interface BuildEvidence {
  script: ScriptEvidence;
  /** The setup file's bytes. */
  setupFile: Uint8Array;
  /** The bytes of the program the build made. */
  program: Uint8Array;
  /** The stage's listing before the bundler ran and after it. */
  stageBefore: readonly TreeEntry[];
  stageAfter: readonly TreeEntry[];
  /** %LOCALAPPDATA%\tauri before and after; null for no such folder. */
  profileBefore: readonly TreeEntry[] | null;
  profileAfter: readonly TreeEntry[] | null;
  /** What lies below the folder of the build's own tools; null for no such folder. */
  localTools: readonly TreeEntry[] | null;
}

/** What a finished build of the setup file made, and what its checks found. */
export interface InstallerReport {
  /** The setup file, a full path. */
  installer: string;
  bytes: number;
  stageBytes: number;
  stageFiles: number;
  findings: Finding[];
}
