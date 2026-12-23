import { runTool } from './tools/run-tool.ts';

// The console's interrupt keys, its closing and an ordinary end, as Windows and Linux tell them.
const STOP_SIGNALS = ['SIGINT', 'SIGBREAK', 'SIGHUP', 'SIGTERM'] as const;

const stop = new AbortController();
for (const signal of STOP_SIGNALS) {
  // Kept to the end: a second interrupt would otherwise end the process beside its database.
  process.on(signal, () => stop.abort());
}

const { exitCode, readerEnded } = await runTool(process.argv.slice(2), {
  // npm runs a script in its package's folder, and names here the one it was called from.
  baseFolder: process.env.INIT_CWD ?? process.cwd(),
  signal: stop.signal,
  print: (text) => process.stdout.write(`${text}\n`),
  printFault: (text) => process.stderr.write(`${text}\n`),
});
process.exitCode = exitCode;
if (!readerEnded) {
  // The process would wait for the thread that still reads. This end gives 1 too.
  process.kill(process.pid, 'SIGKILL');
}
