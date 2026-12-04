// Opens the program's window with the live interface. The interface's development server starts
// first, in this process, and `tauri dev` gets the address that server holds: the window can open
// only a socket this process holds, and a busy port moves the server instead of handing the window
// to whoever holds it. Arguments after `--` go to `tauri dev`, for example
// `npm run dev:window -- --config tauri.dev-bridge.conf.json`.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

// A program with a development address starts only when this variable names that same address:
// the launcher vouches here for the server it holds.
const DEV_SERVER_VARIABLE = 'MYTHORI_DEV_SERVER';
const HOST = '127.0.0.1';
const CLOSE_LIMIT_MS = 5000;

const root = fileURLToPath(new URL('..', import.meta.url));
const web = join(root, 'apps', 'web');
const shell = join(root, 'apps', 'shell');
const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');

// SvelteKit reads its project from the working folder.
process.chdir(web);
const server = await startServer();
const devUrl = addressOf(server);
console.log(`the interface's development server holds ${devUrl}`);

const config = JSON.stringify({ build: { devUrl } });
const child = spawn(process.execPath, [cli, 'dev', '--config', config, ...process.argv.slice(2)], {
  cwd: shell,
  stdio: 'inherit',
  env: { ...process.env, [DEV_SERVER_VARIABLE]: devUrl },
});
let ending = false;
child.on('exit', (code, signal) => {
  if (signal) console.error(`tauri dev ended by the signal ${signal}`);
  end(code ?? 1);
});
child.on('error', (error) => {
  console.error('tauri dev could not start:', error);
  end(1);
});

async function startServer() {
  try {
    const started = await createServer({ server: { host: HOST } });
    await started.listen();
    return started;
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}

// Read from the listening socket, so the window gets the port the server holds.
function addressOf(started) {
  const address = started.httpServer?.address();
  if (typeof address?.port !== 'number') {
    console.error('the development server gave no address');
    process.exit(1);
  }
  return `http://${HOST}:${address.port}`;
}

// `exit` and `error` may both come: the first one ends the launcher.
async function end(code) {
  if (ending) return;
  ending = true;
  await closeServer();
  process.exit(code);
}

// A server that does not close in time ends with the process anyway.
async function closeServer() {
  try {
    const closed = await Promise.race([
      server.close().then(() => true),
      delay(CLOSE_LIMIT_MS, false),
    ]);
    if (!closed) console.error(`the development server did not close in ${CLOSE_LIMIT_MS} ms`);
  } catch (error) {
    console.error('the development server failed to close:', error);
  }
}
