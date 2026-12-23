// Loaded into the real entry with --import, before its own code: the listener's close fails. The
// text is the one main-stop.test.ts looks for.

import { Server } from 'node:http';

const CLOSE_FAILURE = 'close-failure-2b7d';

Server.prototype.close = function close(done?: (error?: Error) => void) {
  done?.(new Error(CLOSE_FAILURE));
  return this;
};
