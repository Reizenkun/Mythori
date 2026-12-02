import { z } from 'zod';

/** What a setting belongs to: the whole program, one workspace or one user. */
export const settingScope = z.enum(['app', 'workspace', 'user']);
