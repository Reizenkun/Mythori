import { fileURLToPath } from 'node:url';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { yapyak } from '@yapyak/vite';
import { defaultClientConditions, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { refuseUnrewrittenTexts } from './scripts/unrewritten-texts.ts';

const isTestRun = Boolean(process.env.VITEST);

// The plugins that rewrite the locale files. That is the development server's work: a test run
// must leave a tracked file as it is, and yapyak has no option for it.
const LOCALE_FILE_WRITERS = ['yapyak:scan', 'yapyak:dev-server'];

function languagePlugins(): Plugin[] {
  const plugins = yapyak();
  if (!isTestRun) {
    return plugins;
  }
  for (const name of LOCALE_FILE_WRITERS) {
    if (!plugins.some((plugin) => plugin.name === name)) {
      throw new Error(`yapyak has no plugin ${name}: a test run could rewrite the locale files`);
    }
  }
  return plugins.filter((plugin) => !LOCALE_FILE_WRITERS.includes(plugin.name));
}

export default defineConfig({
  plugins: [
    tailwindcss(),
    ...languagePlugins(),
    sveltekit({ adapter: adapter({ fallback: 'index.html' }) }),
    // Last, so that it reads a module after yapyak's rewrite.
    refuseUnrewrittenTexts(fileURLToPath(new URL('./src', import.meta.url))),
  ],
  // Vitest resolves packages as a server does, and Svelte's server build cannot mount a component.
  resolve: isTestRun ? { conditions: [...defaultClientConditions] } : undefined,
  // Vitest keeps transformed modules between runs under a key that does not hold the locale files:
  // a module from that cache would keep old translations.
  test: { fsModuleCache: false },
});
