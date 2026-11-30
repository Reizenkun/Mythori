import type { Repository } from '../../src/types/repository.ts';

export function repositoryOf(files: Record<string, string>): Repository {
  return {
    paths: Object.keys(files),
    read(path) {
      const content = files[path];
      if (content === undefined) {
        throw new Error(`The repository holds no file ${path}`);
      }
      return content;
    },
  };
}
