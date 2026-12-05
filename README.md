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

This is the stack as planned: some of its parts are so far only in review, and some are not built yet.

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

As of December 2026 Mythori is in early development. The work is planned in ten stages, and it is now in the Foundation stage. Its goal is a program that installs and starts, with the database, the job queue, model calls and the work's progress on screen.

Mythori is not usable yet. There is no translation and no product screen.

Done, in `main`:

- the repository scaffold with its checks: the TypeScript typecheck, Biome lint and format with the project's own lint rules, vitest, cargo checks of the shell, and a Linux check in WSL that runs the typecheck and the tests of the six packages other than the interface;
- finding the bundled PostgreSQL programs, creating the local database cluster in the data folder, and starting and stopping its server.

In review:

- limits around the database server's start and stop: giving up on a start that stays silent, picking a port again when it is taken, and an orderly stop that falls back to a stop at once and then to a kill of the server's whole process tree, and the database's folders are open only to their owner;
- the model layer and the structured model call on the AI SDK;
- the event stream, with replay after a reconnect;
- an encrypted store for model service keys;
- stopping a started program with its whole process tree;
- the backend's half of the launch: it reads its launch line, listens on the loopback address and guards it with a token;
- a fix to the Linux check.

In progress:

- opening the database and applying migrations;
- the tables of the Foundation stage;
- fixes for hostile model answers in the model layer;
- the desktop shell's half of the launch: the backend runs inside a Windows job object, so that everything dies with the shell.

## To do

The rest of the Foundation stage:

- [ ] the stage's tables
- [ ] the job queue:
  - [ ] claim and lease
  - [ ] stale jobs and splitting
  - [ ] runs and the leading loop
  - [ ] a test that kills the process mid-job
  - [ ] responsiveness under load
- [ ] model services and the five model fields: the three roles, the extraction agent and the "uncensored" model
- [ ] a stub model service with seven failure cases
- [ ] the log of model calls
- [ ] a model role waiting for its service
- [ ] the master key, held by the desktop shell
- [ ] proof that no key leaks
- [ ] the state snapshot and run control
- [ ] the interface's clients for the API and the event stream
- [ ] choosing the data folder
- [ ] a temporary work screen and settings
- [ ] interface languages
- [ ] the border between the data part and the user-machine part
- [ ] an orderly stop and restart of the backend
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
