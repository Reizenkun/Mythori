export { CHOICE_FILE, readRecord, recordChoice } from './system/choice.ts';
export { lookAtFolder } from './system/folder-look.ts';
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
  FolderLook,
  FolderProblem,
  FolderVerdict,
  FormProblem,
  PathFlavor,
  ProgramPlaces,
  RecordRead,
} from './types/data-folder.ts';
