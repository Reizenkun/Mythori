/** The three PostgreSQL programs the part runs: full paths on Windows, names found through PATH elsewhere. */
export interface PostgresPrograms {
  initdb: string;
  postgres: string;
  pgCtl: string;
}

/** Where the database keeps its things inside the data folder. */
export interface DatabasePlaces {
  clusterFolder: string;
  unfinishedClusterFolder: string;
  passwordFile: string;
}
