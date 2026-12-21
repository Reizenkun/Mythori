/** The PostgreSQL programs below their package's folder, as the package's own dist/index.js names them. */
export const PACKAGE_PROGRAMS = {
  initdb: 'native/bin/initdb.exe',
  postgres: 'native/bin/postgres.exe',
  pgCtl: 'native/bin/pg_ctl.exe',
} as const;
