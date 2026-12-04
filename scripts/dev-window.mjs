// Opens the program's window with the live interface. The launcher holds an address of its own on
// 127.0.0.1 and serves the interface's development server through it: the window can open only a
// socket this process holds for as long as it runs, and a restart of the development server does
// not release it. Each live-reload handshake goes to the development server in use, and the page is
// told the held port for its live-reload socket. `tauri dev` gets that address, and an error that
// ends the launcher ends `tauri dev` and the program too. Arguments after `--` go to `tauri dev`,
// for example `npm run dev:window -- --config tauri.dev-bridge.conf.json`.
import { spawn, spawnSync } from 'node:child_process';
import { writeSync } from 'node:fs';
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
const TASKKILL_LIMIT_MS = 5000;

const root = fileURLToPath(new URL('..', import.meta.url));
const web = join(root, 'apps', 'web');
const shell = join(root, 'apps', 'shell');
const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');

// SvelteKit reads its project from the working folder.
process.chdir(web);
const held = createHttpServer();
const relay = createHandshakeRelay();
held.on('upgrade', relay.handle);
const devUrl = await holdAddress(held);
const interfaceServer = await startInterface(held, relay);
console.log(`the launcher holds ${devUrl} for the window`);

const config = JSON.stringify({ build: { devUrl } });
const child = spawn(process.execPath, [cli, 'dev', '--config', config, ...process.argv.slice(2)], {
  cwd: shell,
  stdio: 'inherit',
  env: { ...process.env, [DEV_SERVER_VARIABLE]: devUrl },
});
process.on('exit', endTauriDevWithTheLauncher);
let isEnding = false;
child.on('exit', (code, signal) => {
  if (signal) console.error(`tauri dev ended by the signal ${signal}`);
  end(code ?? 1);
});
child.on('error', (error) => {
  console.error('tauri dev could not start:', error);
  end(1);
});

// Vite answers only through the held server: its requests through the request handler, its
// live-reload handshakes through the relay. The address is held first, since the page is told its
// port; nothing is told the address before Vite answers on it.
async function startInterface(held, relay) {
  try {
    const ws = { server: relay.server, clientPort: held.address().port };
    const started = await createServer({ server: { middlewareMode: true, ws } });
    held.on('request', started.middlewares);
    return started;
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}

// Stands in for the held server where Vite attaches its handshake listeners. Vite attaches one for
// every server it builds, and in a restart the new server's listener comes before the old one's
// leaves: two listeners on one handshake throw. The relay hands each handshake to the listener in
// use only. When that one leaves, the last one attached takes its place; any attached before it
// belongs to a restart that failed.
function createHandshakeRelay() {
  const attached = [];
  let inUse = null;
  return {
    server: {
      on(event, listener) {
        checkHandshakeEvent(event);
        attached.push(listener);
        inUse ??= listener;
      },
      off(event, listener) {
        checkHandshakeEvent(event);
        const index = attached.indexOf(listener);
        if (index !== -1) attached.splice(index, 1);
        if (listener === inUse) {
          attached.splice(0, attached.length - 1);
          inUse = attached[0] ?? null;
        }
      },
    },
    handle(request, socket, head) {
      if (inUse) inUse(request, socket, head);
      else socket.destroy();
    },
  };
}

function checkHandshakeEvent(event) {
  if (event !== 'upgrade') throw new Error(`the handshake relay has no event ${event}`);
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

// A launcher that ends while `tauri dev` runs, by an error of its own too, would leave cargo and
// the program running with no server at their address. Node runs this listener of the process's
// `exit` before it prints an uncaught error, so only synchronous work is done here. Its lines and
// taskkill's own are the evidence: taskkill's status is not read.
function endTauriDevWithTheLauncher() {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const pid = String(child.pid);
  writeSync(
    process.stderr.fd,
    `the launcher is ending while tauri dev (pid ${pid}) still runs: it ends tauri dev and the processes under it\n`,
  );
  const { error } = spawnSync('taskkill', ['/pid', pid, '/T', '/F'], {
    stdio: 'inherit',
    timeout: TASKKILL_LIMIT_MS,
    windowsHide: true,
  });
  if (error) {
    writeSync(
      process.stderr.fd,
      `taskkill could not run or did not end in time (${error.message}): end tauri dev (pid ${pid}) and the processes under it by hand\n`,
    );
  }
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
