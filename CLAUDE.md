# mythori

mythori translates games, visual novels first, with language models: it unpacks a game's text, translates it, checks it and builds a patch the player installs.

State: early development; the Foundation stage is almost done: the program installs, starts, keeps its database, works the job queue, calls model services and shows its progress. It translates one scene at a time; a new game cannot be added yet and no patch is built. What is in `main` and what is left are in `README.md`, sections "Status" and "To do".

## How the program works

One game goes through these parts, in this order:

1. **Extraction.** An extraction agent writes an adapter for the game: Python scripts that unpack the text and put the translation back. The adapter also holds facts about the game: the places where it shows text, the engine's rules for text, how it joins a cut line. The agent's scripts run only in the sandbox.
2. **Game facts.** The one place translation and checking take facts from: characters, terms, forms of address, the narrator. It keeps versions, and a line remembers the version it was translated by. When a fact changes, code finds the lines it touches.
3. **Translation pipeline.** Code sets the order of steps; a model never chooses the next step or the next model. Three model roles, junior, middle and strong, with models the user picks. Steps: cast, scene analysis, merging the facts, manner of speech, the code's check of the facts, translation, the code's work over lines, the check of the translation, edits the human asks for.
4. **Code over lines.** Typography, joins and the engine's rules are done by code, not by a model. A line is written through one point, and every write passes the same checks.
5. **Build.** The program builds a fresh, signed patch. Checks read what the game will get; nothing changes the text after them.
6. **Game watch.** The program runs the built game under a watcher (Frida) and sees crashes, error windows, screenshots, the font the game took and the width of lines.
7. **Assistant.** A chat on the strong model. It does not translate itself: it gives tasks to smaller models and judges their answers.
8. **Accounts and server.** Several people work on one translation. The server keeps the translation data and the model logs; game files never leave a user's machine.

What the human sees: two kinds of records. A **decision** is a question about a fact of the game. A **line** is a line the pipeline could not finish. A failure of a model or a service is a state of the run, not a record.

## Parts

| Part | Built with |
|---|---|
| Shell | Tauri (Rust): the window, starting and stopping the backend, updates. Windows only |
| Interface | SvelteKit in a static build, Svelte 5, Tailwind CSS, Vite; four interface languages from the start |
| Backend | ElysiaJS on Node 24; routes and a stream of events (SSE); no WebSocket for now |
| Database | drizzle ORM on PostgreSQL, one schema for the local mode and the server; locally a real PostgreSQL that the program's own code starts as a child process; on Windows its programs come from the npm package `@embedded-postgres/windows-x64` |
| Job queue | a job survives a killed process and runs exactly once |
| Model layer | Vercel AI SDK; any model service; five model fields: three roles, the extraction agent, the "uncensored" model |
| Sandbox | a launcher in Rust that runs Python in a Windows AppContainer, one container for each project |
| Watcher | Frida, started by the program |

The backend is two modules from the first day:
- **data**: projects, the queue, the logs. It can live on a server.
- **user machine**: the game's files, tools, running the game. It always stays on the user's machine.

They talk only by requests and a stream of events, and the user machine starts every conversation. It is the same inside one application as over the network.

## Lines that hold everywhere

- Everything works for any game, any pair of languages and any model service.
- The watcher and the sandbox are closed to the program's agents: an agent picks from a fixed list of parameters and never hands them code.
- A key of a model service is stored encrypted and reaches no log and no API answer.
- Nothing waits unseen: what failed, was skipped or waits for a decision has a state and a count on the screen.

## Not decided yet

Do not build on this as if it were settled:

- where Mastra is used.

## Checks

Tools: npm workspaces; TypeScript 7, and 6 in `web`, which `svelte-check` needs; Biome for lint and format; `tsc` for types, `svelte-check` in `web`; vitest for tests; cargo for the shell. Node 24 runs the TypeScript sources as they are: there is no build step in development.

A package is `@mythori/<folder>`: `packages/shared`, `packages/data`, `packages/machine`, `packages/system`, `apps/backend`, `apps/web`, `tools/lint`, `tools/installer`, `tools/project-import`. `npm ci` installs them on a clean copy.

Where to run. `npm run …` and `npm test` work from the repository root however its path is typed. npm's own commands that read or write the installed packages (`npm ci`, `npm install`, `npm ls`, `npm audit`) run from the root spelled as the disk spells it, capital letters included: `C:\…`, not `c:\…`. Otherwise `npm ls` can crash with `Cannot read properties of null (reading 'edgesOut')`; the cure is `npm ci` from the disk's spelling.

One package touched:

```
npm run typecheck -w @mythori/<name>
npm test -w @mythori/<name> -- <test folder or file inside the package, for example src/queue/test>
npm run lint -- <touched paths>
```

The path after `--` in `npm test` is read from the package's folder; the paths of `npm run lint` are read from the root.

A test that names no limit has vitest's 5 s, and a hook 10 s; no package sets another default. A test names a limit when its own waits are longer than that, or after a loaded run showed the need; either way it is first read for what it leans on.

A package that others import touched:

```
npm run typecheck
npm test -w @mythori/<name>
npm test -w @mythori/<each package that uses the change>
npm run lint -- <touched paths>
```

Several packages or the root configuration touched:

```
npm run typecheck
npm run lint
npm test
```

The interface touched, besides the above:

```
npm run build -w @mythori/web
```

`npx biome check --write <paths>` applies Biome's fixes and formatting.

A text of the interface added or changed: write it in English as `t('Text')`, imported from `'yapyak'`, in the file of the screen that shows it, with its values as `t('… {name}', { name })`. Add its translations to `apps/web/locales/ru.json`, `ko.json` and `zh-Hans.json` under that file's path; the development server adds the empty entries by itself. `apps/web/locales/` holds the three files and nothing else. When a translation is missing, `npm test -w @mythori/web` fails in `check-translations.test.ts` with the language, the file and the text, and `npm run build -w @mythori/web` stops before Vite. `node apps/web/scripts/run-translation-check.ts` runs that check alone. A test run reads the locale files anew. The rules of a text:

- The first argument of `t()` is a string literal.
- `t` is imported by name from `'yapyak'` in the script that calls it: a component's instance script, not its module script. It is only called, as `t(…)`, `t.as(…)` or `t.in(…)`: never re-exported, passed as a value, put in brackets or a cast, or reached through `import * as`. The tool leaves such a use as it is and the page breaks when it runs, so the build refuses a file the program uses, and so does a test that loads it.
- `t()` is called where the text is rendered, never at the top level of a module. In a component's script it stands inside `$derived(…)`, a function or a default of `$props()`; anywhere else there it is read once, and the check names the line. A declaration tag in the markup (`{const …}`, `{let …}`) is read once too and named the same way: give it `$derived(…)`, as in `{const label = $derived(t('…'))}`. In a `.ts` or `.svelte.ts` module it stands inside a function: a class field there is refused too. A component keeps the failure or the code in `$state` and calls `t()` in the markup or in a `$derived`; a translated string kept in `$state` stays in the old language after a switch.
- No check sees these, so do not write them: a text stored by code that runs once inside a function (`onMount`, a handler that puts `t()` into `$state`, a callback called at once such as `items.map(() => t(…))`); a text function of another file called once at the top of a component's script; `await import('yapyak')`.
- No literal braces in a text, and no apostrophe before a brace.
- A plural holds every form of its language: `one` and `other` in English; `one`, `few`, `many` and `other` in Russian; `other` in Korean and Chinese. `=1` does not stand in for `one`.
- A number from a refusal's `details` passes `Number.isFinite` before it goes into a text.
- Simplified Chinese uses mainland terms. Korean: statements in the 합니다 style, requests in -세요. The data service is «数据服务» and «데이터 서비스».

A table changed: edit its schema in `packages/data/src/database/store/schema/`, then from `packages/data`:

```
npx drizzle-kit generate --name=<words that say what changed>
```

A second run must print "No schema changes, nothing to migrate". Only one branch at a time adds a migration, made on top of the latest `main`: drizzle applies only the migrations newer than the newest one a database has applied, and skips an older one without a word.

Rust in the shell. The shell carries the built interface, so build it first, from the root: `npm run build -w @mythori/web`. Without `apps/web/build` every cargo command that compiles the shell (`check`, `clippy`, `build`, `run`, `test`) fails with "The `frontendDist` configuration is set to `"../web/build"` but this path doesn't exist". A program built by cargo shows the interface as it was when the shell last compiled. Then, from `apps/shell`:

```
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo clippy --all-targets --features dev-bridge -- -D warnings
cargo test
cargo test --features dev-bridge
cargo check --release --features dev-bridge
```

The last command must fail, with the error that the `dev-bridge` feature must never be compiled in a release profile; any other outcome is a failed check. `cargo test` holds the proof that a build for users has no development bridge: its crate is not among the release dependencies, and no release config names it or `withGlobalTauri`. With `--features dev-bridge` it also proves that the bridge refuses a browser's connection. `cargo test` also starts the real program eight times, one start after the other: six starts open the window for a few seconds, and two are second copies that give way to the one that runs. A real PostgreSQL starts four times in a temporary data folder, once under a backend the test starts itself and three times under the program, and in one of those the test kills the backend. These tests fail with the reason while another copy of the program runs, and are left out with `--features dev-bridge`, which starts neither the program nor PostgreSQL. Every `cargo test` needs `node` on PATH and `npm ci`: its rows run stand-ins on Node, and two start the real backend, without a database. Once compiled it takes about 39 s, about 25 s of it these tests, and about 15 s with `--features dev-bridge`. Both are heavy runs, with the feature and without: one at a time on the machine. A debug build keeps its journal and its master key in a service folder of its own, `%LOCALAPPDATA%\app.mythori.desktop.debug`, and by itself never puts either in the installed copy's folder, `%LOCALAPPDATA%\app.mythori.desktop`. `MYTHORI_SERVICE_FOLDER` names another folder for a debug build; naming the installed copy's folder there is the only way a debug build uses the installed master key. Tauri still makes the installed copy's folder and keeps the window's browser data (`EBWebView`) there, and no uninstaller removes the debug folder. A console that does not find `cargo` has it in `%USERPROFILE%\.cargo\bin`, where rustup puts it: add that folder to PATH in the same command. Tauri stays at 2.12: the bridge's crate does not accept 2.13.

The setup file, from the repository root, under the heavy-run lock: `npm run build:installer`. It needs `cargo` on PATH, the Visual C++ Build Tools and exactly Node 24.21.0 as nodejs.org publishes it, and the first time the internet: the bundler downloads NSIS into `apps/shell/target/.tauri`. What it makes lies under `apps/shell/target/`: the program's files put together (`stage`), the release build, and the setup file in `release/bundle/nsis`; it also rebuilds `apps/web/build` and writes a few generated folders of `apps/shell` and `apps/web` that git ignores. A build that ran to its end prints as its last line of standard output one JSON line with the setup file's path, its size and what the checks of the build found; a finding ends it with exit code 1. A failure ends it with exit code 1 too, with its reason on standard error and no such line. It refuses to start while `CARGO_TARGET_DIR`, `CARGO_BUILD_TARGET_DIR` or `CARGO_BUILD_TARGET` is set, and cargo runs with `--locked`: a `Cargo.lock` that does not fit `Cargo.toml` fails the build. Build a setup file only with this command: Tauri's own command skips the checks. A setup file is never started on the user's Windows without the user's word.

Projects of an earlier project file. `npm run import -w @mythori/project-import -- --from <file> --list` shows the ids of the file's projects. `npm run import -w @mythori/project-import -- --from <file> --project <id> [--project <id> …] --data-folder <folder>` brings them into Mythori's data folder: Mythori is closed meanwhile, and was opened once before, so that its database is there and up to date. `--new-data-folder <path>` in place of `--data-folder` makes a folder for a trial. The file is only read. It gives a project's lines with their translations and history, and its facts: characters, terms and forms of address. For each project the tool prints its numbers in the file and in the database. The lines and the facts are each kept or not by their own numbers: newly imported ones whose numbers differ without a told reason are not kept, and the exit code is 1. A second run changes neither. It brings the facts to a project whose lines were imported before them, and takes the names for the translator's request from the file again, unless the file's lines have changed since. A project imported before from other contents of the file is told in words, with exit code 0. With one `--project`, `--rules <file>` also gives the project's places the engine's rules, from a JSON file that holds the rules of each place under its name (`placeRules` in `packages/shared/src/schemas/project/projects.ts`); it works on a project that was imported before too. A place the file names gets its rules anew as a whole, and the others keep theirs. The tool then prints, for each place, how many translated lines break each rule. A wrong file ends the run before the data folder is opened, and a name the project has no place for writes no rule; the exit code is 1 in both cases. The tool works on Windows only, and `npm run check:linux` does not run its tests.

Linux, before a push that touches `packages/shared`, `packages/data`, `packages/machine`, `packages/system`, `apps/backend` or `tools/lint`, and when a task's check asks for it:

```
npm run check:linux
```

It runs the typecheck and the tests of those six packages in WSL, distribution `Ubuntu-24.04`, for the last commit of the current branch: commit first. The run fails right after `npm ci` when the install is not whole: npm leaves out an optional package it could not download, such as a tool's binary for Linux, and still exits 0. Run the check again. Everything the run makes lies in `~/mythori-check` there and is removed at the end; the run fails if that folder or one of its processes is left. `npm ci`, the typecheck and the tests cannot write anywhere else in that home folder by a path of the file system: they run in a user namespace and a mount namespace of their own, made with `unshare`, where the home folder is read-only and only `~/mythori-check` can be written. Before they start, the run proves it from the kernel's mount table and by a folder it tries to make in the home folder, which the kernel must refuse as read-only; a run that could not prove it fails. So what other programs write in that home folder during a run does not matter, and the run does not scan it. The run does not start when anything is mounted inside the home folder. Not closed: `/tmp`; a file of the home folder that has a second name outside it; a program that a step asks the systemd user manager or the Docker daemon of that distribution to start, which runs outside the namespaces and outside the run's list of processes; and the script's own commands outside those steps (the unpacking of the commit, and at a first run the install of Node and PostgreSQL below). This keeps out mistakes and stray writes of tools, not code that means to get out. After a change to `scripts/check-linux.sh`, run from the root `wsl.exe -d Ubuntu-24.04 -- bash scripts/test/check-linux.test.sh`: it tries the read-only home folder, its proof and the list of left processes on temporary folders under `/tmp` there. Node for the run lives in `/opt/mythori`, and PostgreSQL 18 comes from apt.postgresql.org; both stay, and the first run installs them, which needs `sudo` without a password. Three more things of the PostgreSQL install stay: the apt source of apt.postgresql.org; the setting `/etc/postgresql-common/createcluster.d/mythori-check.conf`, which keeps a PostgreSQL server package installed there later from making a cluster by itself; and `postgresql.service` disabled. The run does not install into a distribution that already has PostgreSQL clusters, whose `postgresql.service` is not the unit as its package ships it, or in which `create_main_cluster` is not off in effect; and it stops when a cluster of version 18 exists. The run needs the systemd user manager in the distribution, and user and mount namespaces that an ordinary user may make; without the namespaces it stops with exit 2 before it installs anything. The interface and the shell have no Linux check.

To see the window with the live interface, from the repository root: `npm run dev:window`. The launcher holds an address of its own on `127.0.0.1` for as long as it runs (port 15173, or a free one when that is refused), serves the interface's development server through it and gives that address to the window. Start the development bridge, through which an agent sees and drives the window, with `npm run dev:window -- --config tauri.dev-bridge.conf.json`. While it runs, any program on this machine can drive the window through `127.0.0.1`, port 9223 or the next free one: the socket has no password. It refuses a browser's connection. Stop it when the work is done.
