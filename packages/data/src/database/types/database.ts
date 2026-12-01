/** The three PostgreSQL programs the part runs: full paths on Windows, names found through PATH elsewhere. */
export interface PostgresPrograms {
  initdb: string;
  postgres: string;
  pgCtl: string;
}
