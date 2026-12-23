import { setTimeout as delay } from 'node:timers/promises';
import type { StubChatAnswer } from '@mythori/data/test-service/index.ts';
import { startServiceStub } from '@mythori/data/test-service/index.ts';
import { answerWith, numberedLines } from './numbered-lines.ts';

// A stand-in for a model service, for a look at the translation of a scene in the window: it asks
// for no key and costs nothing. Started from the repository's root, until Ctrl+C:
//
//   node apps/backend/test/app/project/stand-in-service.ts [mode]
//
// In the program's settings add an OpenAI-compatible service with the address it prints and any
// key, and choose its model as the junior model. The address is the same at every start, so the
// service stays as it is while the stand-in is started again in another mode:
//
//   whole    a text for every line asked for, with the time of the answer; also when left out
//   fewer    no text for every fifth line
//   slow     as whole, each answer after 15 s: time to pause the run or to edit a line meanwhile
//   refusal  every request is refused as by a model that will not answer: no line is written, and
//            each is counted as refused
//   outage   every request is answered 503: the role waits for its service

const PORT = 15_180;
const MODEL_ID = 'stand-in';
const SLOW_MS = 15_000;
const FEWER_STEP = 5;

const MODES = ['whole', 'fewer', 'slow', 'refusal', 'outage'] as const;
type Mode = (typeof MODES)[number];
type Lines = ReturnType<typeof numberedLines>;

function modeOf(argument = 'whole'): Mode {
  const mode = MODES.find((name) => name === argument);
  if (mode === undefined) {
    throw new Error(`there is no mode "${argument}": give one of ${MODES.join(', ')}`);
  }
  return mode;
}

function translationOf(lines: Lines): StubChatAnswer {
  const time = new Date().toLocaleTimeString('en-GB');
  return answerWith(lines.map(({ n, source }) => ({ n, text: `[${time}] ${source}` })));
}

async function answerIn(mode: Mode, lines: Lines): Promise<StubChatAnswer> {
  switch (mode) {
    case 'whole':
      return translationOf(lines);
    case 'fewer':
      return translationOf(lines.filter(({ n }) => n % FEWER_STEP !== 0));
    case 'slow':
      await delay(SLOW_MS);
      return translationOf(lines);
    case 'refusal':
      return { kind: 'error', status: 400, message: 'content_policy: the stand-in refuses' };
    case 'outage':
      return { kind: 'error', status: 503, message: 'the stand-in is down' };
  }
}

const mode = modeOf(process.argv[2]);
const { baseUrl } = await startServiceStub({
  apiKey: null,
  models: [{ id: MODEL_ID }],
  port: PORT,
  chat: (request) => {
    const lines = numberedLines(request);
    console.log(`${new Date().toLocaleTimeString('en-GB')} asked for ${lines.length} lines`);
    return answerIn(mode, lines);
  },
});
console.log(`the stand-in answers at ${baseUrl}, model ${MODEL_ID}, mode ${mode}`);
