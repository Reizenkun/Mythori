import type { z } from 'zod';
import type { promptName, promptNameKind } from '../../schemas/project/prompt-names.ts';

export type PromptNameKind = z.infer<typeof promptNameKind>;
export type PromptName = z.infer<typeof promptName>;
