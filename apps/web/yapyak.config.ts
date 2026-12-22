import { svelte } from '@yapyak/svelte/processor';
import { defineConfig } from 'yapyak/config';

export default defineConfig({
  sourceLocale: 'en',
  defaultLocale: 'en',
  include: ['src'],
  // Replaces the tool's own list, which leaves out a page folder named build without a word.
  exclude: ['**/test/**', '**/*.d.ts'],
  processors: [svelte()],
  detectUserLocale: true,
  syncHtmlAttributes: true,
});
