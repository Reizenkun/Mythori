export interface DataAddress {
  /** Scheme, host and port only, such as http://127.0.0.1:4100. */
  baseUrl: string;
  /** The launch token data checks on every request. */
  token: string;
}
