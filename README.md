<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="readme/mythori-on-dark.svg">
    <img src="readme/mythori-on-light.svg" alt="Mythori" height="48">
  </picture>
</h1>

English | [Русский](README.ru.md)

Mythori translates games with language models, visual novels first. It unpacks a game's text, translates it, checks it and builds a patch the player installs. It is meant to work for any game, any pair of languages and any model service.

Mythori is in early development and is not usable yet. See [Status](#status).

## How it works

One game goes through these parts, in this order.

1. **Extraction.** An agent writes an adapter for the game: scripts that unpack the text and put the translation back. The scripts run only in a sandbox.
2. **Game facts.** One versioned place for characters, terms, forms of address and the narrator. A line remembers the version of the facts it was translated by.
3. **Translation pipeline.** Code sets the order of steps, and a model never chooses the next step. There are three model roles, and the user picks the model for each.
4. **Code over lines.** Typography, joins and the engine's rules are done by code, not by a model. Every write of a line passes the same checks.
5. **Build.** Mythori builds a fresh, signed patch. The checks read what the game will get.
6. **Game watch.** The built game runs under a watcher. The watcher sees crashes, error windows, screenshots, the font the game took and the width of lines.
7. **Assistant.** A chat on the strong model. It gives tasks to smaller models and judges their answers.
8. **Accounts and server.** Several people work on one translation. The server keeps the translation data and the model logs, and game files never leave a user's machine. A server holds several teams, each with its own projects and model service keys.

## What a person sees

Mythori shows two kinds of records:

- a **decision**, a question about a fact of the game;
- a **line**, a line the pipeline could not finish.

A failure of a model or a service is not a record. It is a state of the run.

Nothing waits unseen. What failed, was skipped or waits for a decision has a state and a count on the screen.

A model service's key is stored encrypted. It never reaches a log or an API answer.

## Planned stack

This is the stack as planned, and not all of it is built yet: [Status](#status) says what is in `main`.

| Part | Technology |
|---|---|
| Desktop shell | Tauri (Rust), Windows only |
| Interface | SvelteKit in a static build, Svelte 5, Tailwind CSS, Vite; four interface languages |
| Backend | ElysiaJS on Node 24: routes and a server-sent event stream |
| Database | PostgreSQL through drizzle ORM, one schema for the local program and the server; locally a real PostgreSQL that the program starts itself |
| Model calls | Vercel AI SDK, any model service |
| Sandbox | a launcher in Rust that runs Python in a Windows AppContainer |
| Game watcher | Frida |

The repository holds npm workspaces and the shell's Rust crate:

| Folder | What it is |
|---|---|
| `packages/shared` | code the other packages share |
| `packages/data` | projects, the queue, the logs; can live on a server |
| `packages/machine` | the game's files, tools, running the game; always stays on the user's machine |
| `packages/system` | code of the operating system that both modules need: starting a program and stopping its process tree |
| `apps/backend` | the backend |
| `apps/web` | the interface |
| `apps/shell` | the desktop shell, a Rust crate |
| `tools/lint` | the project's own lint rules |

A package is named `@mythori/<folder>`, for example `@mythori/data`.

## Status

As of 22 December 2026 Mythori is in early development. The work is planned in ten stages, and it is now in the Foundation stage. Its goal is a program that installs and starts, with the database, the job queue, model calls and the work's progress on screen.

Mythori is not usable yet. There is no translation and no product screen.

This section and "To do" below describe the `main` branch on that day. A thing counts as done once it is in `main`; work in review is in the [open pull requests](https://github.com/Reizenkun/mythori/pulls).

In `main`:

- **Checks.** The repository scaffold with its checks: the TypeScript typecheck, Biome lint and format with the project's own lint rules, vitest, cargo checks of the shell, and a Linux check in WSL that runs the typecheck and the tests of the six packages other than the interface.
- **Database.** Finding the bundled PostgreSQL programs and creating the local database cluster in the data folder. Starting and stopping its server, with limits: a start that stays silent is given up, a start that cannot bind its port is tried again on a new one, an orderly stop falls back to a stop at once and then to a kill of the server's whole process tree, and the database's folders are open only to their owner. Opening the local database or a server's and applying migrations, with a limited wait for a connection. The first tables: users, workspaces, settings, model services and the models each service offers, model fields, the holds of a role waiting for its service, runs, jobs and their attempts, the log of model calls, and events.
- **Job queue.** The queue's store, with its tests: a job is claimed by one executor at a time, by priority, under a lease the executor keeps alive; only the attempt that owns a job finishes it; when the write a job ends with reports that the job's basis changed, the store keeps nothing of that write and closes the job with the reason the write gave; a job can be split in halves; a job requeued while it ran is not closed when that run ends but starts over from the requeue's basis, yet a split still closes it and its halves start from that basis, and a cancel drops the requeue; one program at a time can take the lead of the queue, and the leader can return the jobs of an executor that died. A claimed job is run to its end, with a limit for work that ignores its stop. The loop that leads the queue, with its tests: it returns the jobs a dead executor left, takes the jobs of a running run while their model role has a free place, leaves the jobs of a role that waits, works alone a job whose executor died twice and fails it at the fourth death, and ends a run that has nothing left to do; tests kill the program in the middle of its jobs and time a route's answers while ten jobs are at work. Run control, with its tests: a run can be started, paused, resumed, stopped and ended with a report. The backend starts the loop once the database is open, writes the loop's faults to its journal and stops the loop before it closes the database; it serves the run's snapshot and the calls that control a run. Tests with a job kind of their own follow a run over HTTP, in the event stream and in the snapshot: its jobs at work, a pause, a stop, and the report at its end.
- **Model calls.** The structured call on the AI SDK; an unreadable answer read line by line; classes of a service's errors; the pace of requests; limits for hostile answers. Model services are kept and checked, their key and their model list; the five model fields are stored and resolved to a model; the data part has routes for both, with their tests, and the backend serves them once the database is open. A stub model service over HTTP, and tests of the call against it: an unreadable answer; a server's 500 or 503, classed as transient; a refused key; a refusal for content; a rate limit told in a 429 answer, which the pace of requests waits out; a time limit; and an answer cut off by its length.
- **Keys.** A service key is stored encrypted with a master key. The desktop shell keeps the master key, protected by Windows for the user's account, and hands it to the backend at start, by neither the environment nor the command line.
- **Events.** The data part's event stream, with replay after a reconnect, its route and its tests; the interface's client that follows a stream and reconnects. The backend serves the stream once the database is open.
- **Backend.** It starts from the shell's launch line, listens on the loopback address and guards it with a token. It answers a rejected request without what the request sent, and an unexpected error with a code while the error's text goes to the journal. It opens the database in the chosen data folder and, until the database is open, refuses the requests that need it. It serves a health route, the choice of the data folder, and the data part's side of the border: a greeting that compares contract versions, and a stream of pings. Once the database is open, it also serves the model services, the model fields, the event stream and the run. At a line `stop` on its standard input it closes its listener, stops the queue's loop and closes its database, each under a limit, writes to the journal how each ended, and exits.
- **Desktop shell.** The window; the backend runs inside a Windows job object, so everything dies with the shell; closing the window asks the backend to stop, and a backend that has not stopped within 50 seconds is ended with its whole process tree; a backend that ends by itself is noticed, and what it left running is ended; one copy of the program at a time; a development bridge that a build for users does not hold.
- **Interface.** Clients for the shell, the connection, the API and the event stream; a probe page that shows whether the shell is there and what the backend's health route answers.
- **User machine.** The check and the record of a chosen data folder; the client that greets the data part and follows its stream, tried against it across two processes. The program links its own user-machine part to its data part this way at start, tries again after a break, and writes the link's state to its journal.
- **Processes.** Starting a program and stopping its whole process tree, in a package of its own that the database server uses.

As of 22 December 2026 these parts are built and tested, and the program joins them, except for what "To do" below names and for this:

- the program has no kind of job yet and adds no jobs, so the queue's loop has none to take: a run that is started ends at the loop's next pass, with a report of zeros;
- the program resolves no model field to a model and makes no structured call: it asks a model service only to check it and to list its models;
- no page of the interface follows the event stream.

## To do

The rest of the Foundation stage, as of 22 December 2026:

- [ ] the log of model calls: its table is there, without a writer
- [ ] a model role waiting for its service: its table is there, and the queue's loop leaves the jobs of such a role in the queue; nothing tells the loop yet which role waits
- [ ] proof that no key reaches a log or an API answer; tests already check the answers of the model-service routes and the row they store
- [ ] the screen that asks for the data folder
- [ ] removing old events: nothing removes them yet
- [ ] a temporary work screen and settings
- [ ] interface languages
- [ ] a restart of the backend at a person's request
- [ ] the installer
- [ ] a check on a clean Windows
- [ ] first-run setup, and moving the program to the chosen folder

The later stages:

- [ ] data and import of projects: the versioned game facts
- [ ] code over lines: line checks, typography, engine rules, one point where a line is written
- [ ] the translation pipeline
- [ ] extraction and build
- [ ] game watch
- [ ] the assistant
- [ ] accounts and the server: sign-in, teams, shared projects, roles
- [ ] the interface, built to its design
- [ ] the sandbox for the agent's Python scripts

## Development

You need:

- Windows, with Node 24 and npm;
- Rust, installed with rustup, for the shell;
- the Microsoft C++ Build Tools and WebView2, which Tauri needs on Windows (WebView2 ships with Windows 11);
- optionally WSL with the `Ubuntu-24.04` distribution, for the Linux check.

From the repository root:

```
npm ci
npm run typecheck
npm run lint
npm test
```

Run `npm ci` from the root spelled as the disk spells it: `C:\…`, not `c:\…`. `CLAUDE.md` explains why.

To see the window with the live interface, from the repository root:

```
npm run dev:window
```

The launcher holds an address of its own on `127.0.0.1` for as long as it runs (port 15173, or a free one when that is refused), serves the interface's development server through it and gives that address to the window.

The full list of checks, and where to run each of them, is in [CLAUDE.md](CLAUDE.md). Read it before the first Linux check (`npm run check:linux`): that check installs tools into the WSL distribution.

Every change goes through a pull request, and pull requests are kept small.
