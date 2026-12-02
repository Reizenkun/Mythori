import { text } from 'node:stream/consumers';
import { readEvents, sayHello } from '@mythori/machine/src/data-link/index.ts';

// The machine in a process of its own, as it will run beside data: it reads where data is from
// standard input, says hello, and when data takes it, waits for the first event.

interface MachineInput {
  baseUrl: string;
  token: string;
  contract: number;
}

function printLine(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function main(): Promise<void> {
  const input = JSON.parse(await text(process.stdin)) as MachineInput;
  const address = { baseUrl: input.baseUrl, token: input.token };
  const hello = { programVersion: '0.0.0', system: process.platform, contract: input.contract };
  const answer = await sayHello(address, hello);
  printLine({ hello: answer });
  if (!answer.compatible) {
    return;
  }
  for await (const event of readEvents(address)) {
    printLine({ event });
    break;
  }
}

// The exit code is set, not forced: the process ends once standard error has taken the line.
try {
  await main();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  process.stderr.write(`machine: ${reason}\n`);
  process.exitCode = 1;
}
