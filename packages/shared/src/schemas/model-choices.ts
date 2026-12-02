import { z } from 'zod';

/** The five fields where the user picks a model: three roles, the uncensored model and the extraction agent. */
export const modelField = z.enum(['junior', 'middle', 'strong', 'uncensored', 'extraction_agent']);
