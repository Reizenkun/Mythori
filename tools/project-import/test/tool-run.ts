import { tmpdir } from 'node:os';
import { runTool } from '../src/tools/run-tool.ts';
import type { ToolEnd } from '../src/types/import.ts';

interface ToolRun extends ToolEnd {
  /** What the tool said of what it did, and of what went wrong. */
  said: string;
  faults: string;
}

/** Runs the tool inside the test's own process. */
export async function toolRun(
  args: readonly string[],
  signal: AbortSignal = new AbortController().signal,
): Promise<ToolRun> {
  const said: string[] = [];
  const faults: string[] = [];
  const end = await runTool(args, {
    baseFolder: tmpdir(),
    signal,
    print: (text) => said.push(text),
    printFault: (text) => faults.push(text),
  });
  return { ...end, said: said.join('\n'), faults: faults.join('\n') };
}
