import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/database/store/schema/**/*.ts',
  out: './migrations',
});
