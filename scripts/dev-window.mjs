// Opens the program's window with the live interface. The launcher holds an address of its own on
// 127.0.0.1 and serves the interface's development server through it: the window can open only a
// socket this process holds for as long as it runs, and a restart of the development server does
// not release it. `tauri dev` gets that address. Arguments after `--` go to `tauri dev`, for
// example `npm run dev:window -- --config tauri.dev-bridge.conf.json`.
import { spawn } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

// A program with a development address starts only when this variable names that same address:
// the launcher vouches here for the address it holds.
const DEV_SERVER_VARIABLE = 'MYTHORI_DEV_SERVER';
const HOST = '127.0.0.1';
// The launcher's own port. The same address from run to run keeps the window's stored data and
// spares a recompile of the shell, and Vite's usual 5173 is where other projects' servers live.
const FIRST_PORT = 15173;
const CLOSE_LIMIT_MS = 5000;

const root = fileURLToPath(new URL('..', import.meta.url));
const web = join(root, 'apps', 'web');
const shell = join(root, 'apps', 'shell');
const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');

// SvelteKit reads its project from the working folder.
process.chdir(web);
const held = createHttpServer();
const interfaceServer = await startInterface(held);
const devUrl = await holdAddress(held);
console.log(`the launcher holds ${devUrl} for the window`);

const config = JSON.stringify({ build: { devUrl } });
const child = spawn(process.execPath, [cli, 'dev', '--config', config, ...process.argv.slice(2)], {
  cwd: shell,
  stdio: 'inherit',
  env: { ...process.env, [DEV_SERVER_VARIABLE]: devUrl },
});
let isEnding = false;
child.on('exit', (code, signal) => {
  if (signal) console.error(`tauri dev ended by the signal ${signal}`);
  end(code ?? 1);
});
child.on('error', (error) => {
  console.error('tauri dev could not start:', error);
  end(1);
});

// Vite answers only through the held server, its live-reload socket included. Its handler is in
// place before the held server listens, so no request meets a server without one.
async function startInterface(held) {
  try {
    const started = await createServer({ server: { middlewareMode: true, hmr: { server: held } } });
    held.on('request', started.middlewares);
    return started;
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}

// The first port is the launcher's own; when it is refused, any free port will do.
async function holdAddress(held) {
  try {
    await listen(held, FIRST_PORT);
  } catch (refusal) {
    console.error(
      `the launcher's port ${FIRST_PORT} is refused (${refusal.message}): it takes a free one`,
    );
    try {
      await listen(held, 0);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  }
  return `http://${HOST}:${held.address().port}`;
}

function listen(held, port) {
  return new Promise((resolve, reject) => {
    const onListening = () => {
      held.off('error', onError);
      resolve();
    };
    const onError = (error) => {
      held.off('listening', onListening);
      reject(error);
    };
    held.once('listening', onListening);
    held.once('error', onError);
    held.listen(port, HOST);
  });
}

// `exit` and `error` may both come: the first one ends the launcher.
async function end(code) {
  if (isEnding) return;
  isEnding = true;
  await closeInterface();
  process.exit(code);
}

// The held server is not closed: it ends with the process. A development server that does not
// close in time ends with it too.
async function closeInterface() {
  try {
    const hasClosed = await Promise.race([
      interfaceServer.close().then(() => true),
      delay(CLOSE_LIMIT_MS, false),
    ]);
    if (!hasClosed) console.error(`the development server did not close in ${CLOSE_LIMIT_MS} ms`);
  } catch (error) {
    console.error('the development server failed to close:', error);
  }
}
