export { CHOICE_FILE, readChoice, recordChoice } from './system/choice.ts';
export {
  checkDataFolder,
  DATA_SUBFOLDER,
  defaultDataFolder,
  MAX_DATA_FOLDER_LENGTH,
  RUNTIME_FOLDER,
} from './tools/check-folder.ts';
export { folderForm } from './tools/folder-form.ts';
export { isSameOrInside } from './tools/inside.ts';
export type {
  FolderForm,
  FolderProblem,
  FolderVerdict,
  FormProblem,
  PathFlavor,
  ProgramPlaces,
  RecordedChoice,
} from './types/data-folder.ts';
