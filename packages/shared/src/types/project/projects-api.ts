import type { z } from 'zod';
import type {
  lineEdit,
  lineEditAnswer,
  lineIssue,
  lineIssueCode,
  linesAnswer,
  lineView,
  projectSummary,
  projectsAnswer,
  sceneHead,
  sceneJob,
  sceneRow,
  scenesAnswer,
  sceneTranslationAnswer,
  translateAnswer,
  translationView,
} from '../../contract/projects-api.ts';

export type ProjectSummary = z.infer<typeof projectSummary>;
export type ProjectsAnswer = z.infer<typeof projectsAnswer>;
export type SceneHead = z.infer<typeof sceneHead>;
export type SceneRow = z.infer<typeof sceneRow>;
export type ScenesAnswer = z.infer<typeof scenesAnswer>;
export type TranslationView = z.infer<typeof translationView>;
export type LineView = z.infer<typeof lineView>;
export type LinesAnswer = z.infer<typeof linesAnswer>;
export type LineEdit = z.infer<typeof lineEdit>;
export type LineEditAnswer = z.infer<typeof lineEditAnswer>;
export type LineIssueCode = z.infer<typeof lineIssueCode>;
export type LineIssue = z.infer<typeof lineIssue>;
export type TranslateAnswer = z.infer<typeof translateAnswer>;
export type SceneJob = z.infer<typeof sceneJob>;
export type SceneTranslationAnswer = z.infer<typeof sceneTranslationAnswer>;
