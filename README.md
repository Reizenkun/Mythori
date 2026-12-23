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
| `tools/installer` | the build of the setup file |
| `tools/project-import` | the tool that brings projects from an earlier project file into a data folder |

A package is named `@mythori/<folder>`, for example `@mythori/data`.

## Status

As of 23 December 2026 Mythori is in early development. The work is planned in ten stages, and it is now in the Foundation stage. Its goal is a program that installs and starts, with the database, the job queue, model calls and the work's progress on screen. Parts of the later stages are already here: the import of projects, the facts of the game with their corrections, and the translation of one scene at a time.

Mythori is not usable yet: a new game cannot be added, and no patch is built. What the program does today: it starts, asks where to keep its data, opens its database there, keeps the model services and the models the user picks, shows projects with their scenes, lines and facts, checks the facts and asks for what they lack, translates a scene with a model, saves a person's edits, and shows the work's progress.

This section and "To do" below describe the `main` branch on that day. A thing counts as done once it is in `main`; work in review is in the [open pull requests](https://github.com/Reizenkun/mythori/pulls).

In `main`:

- **Checks.** The TypeScript typecheck, Biome lint and format with the project's own rules, the tests of every package, and the cargo checks of the shell. The typecheck and the tests of six packages, all but the interface, the installer and the import tool, also run on Linux, in WSL.
- **Database.** A real PostgreSQL that comes with Mythori. The program creates its database in the data folder, starts and stops it, and brings its tables up to date; after a crash the database recovers at the next start. A start or a stop of the database's server that hangs is cut short. The database's folders are open only to their owner and, on Windows, to the system account. There are tables for users and workspaces, settings, model services and fields, waiting roles, runs and jobs, the log of model calls, events, and projects with their scenes, lines, names, translations and facts: characters, terms, forms of address and who narrates a scene. The facts of a project have a version, a mark on each value a person set, and a history of changes.
- **Job queue.** A job is done by one worker at a time. The job of a dead worker goes back to the queue, or is closed as failed after four such deaths in a row. A test kills the worker three times amid a thousand jobs, and each job ends exactly once. A job can be split in two, closed as out of date when what it was made from has changed, or closed as failed, with the class of the failure and, where the job gave one, the reason. A run of the work can be started, paused, resumed and stopped, and ends with a report. The backend works the queue while its database is open. There is one kind of job so far: the translation of a scene.
- **Model services.** Anthropic, OpenAI, Google, OpenRouter and any service that speaks OpenAI's protocol. Mythori checks a service and its key and gets the list of its models. There are five model fields: the three roles, the extraction agent and the "uncensored" model. Each field holds one model.
- **Model calls.** A call asks a model for an answer of a given shape; one that cannot be read as asked is read line by line when the job gives a reader for its lines. The call keeps to the pace the service allows and names the cause of a failure. Each call is written to a log with its tokens, time, cost and outcome, and a failed or repaired one also with the text that came. Tests try the call against a stand-in service: unreadable answers, refusals, a rate limit, a time limit, broken connections. Through OpenRouter the limit of an answer's length leaves room for the reasoning of a model that the service's list says reasons, within the length of an answer the list gives for it.
- **Waiting for a service.** When a model's service fails, the jobs of that role wait in the queue, and no other model takes them. After a pause one call tries the service again, and the pauses grow while the trouble lasts. The wait ends at once when the user saves another model or the service's new address or key, or when a check of the service passes. A job the service keeps refusing while it answers others is closed as failed, with the service's words.
- **Translation.** A job translates one scene with the junior model, part by part. Each part is saved as soon as it is translated, and an interrupted job goes on from the first part not saved. The model gets the lines with their speakers, a few lines around them, rules of style for the language, and what the facts of the game say of these lines: the characters and terms they name, and the manner of speech and the form of address of those who speak. Each translated line keeps the version of the facts it was translated by. A project whose facts were not imported is translated with the names and terms of its import. A part the model fails to answer is asked again in smaller ones; lines that still have no text are counted on the scene's page. A request whose reasoning setting the model's service refused is asked again without it, and such requests are counted there too. The translation can be cancelled there: the lines already written stay, and the scene can be translated again from its first line.
- **Lines.** Apart from the import, a line's translation is written in one place. A model never replaces what a person changed last or accepted, and a person replaces only the text they saw. A translation is not written when it keeps letters of the original's own script or starts one of its lines with a mark of the program's request to the model. Latin letters, a script both languages share, the game's markup listed for the line and a mark the original itself holds do not count. A model's refused text is counted on the scene's page, which gives the numbers of the lines left unwritten, the first 20 of them. A person sees what was found and may save the text as it is. Every version is kept; no page shows the older ones yet.
- **Import of projects.** `npm run import -w @mythori/project-import` brings projects from an earlier project file into a data folder, on Windows only and with Mythori closed: the lines with the history of their translation, the scenes and the steps between them, the speakers, and the characters, terms and forms of address with a mark on what a person set. It compares the numbers of the file with those of the database, the lines and the facts separately, and keeps no newly imported lines or facts whose numbers differ for a reason it cannot name. With `--rules <file>` it also gives the places of one project the engine's rules for their text (a capacity, forbidden characters, replacements) and counts the lines that break them; it changes no translation.
- **Keys.** A service's key is stored encrypted with a master key. The desktop shell keeps the master key, protected by Windows for the user's account, and hands it to the backend by neither the environment nor the command line. What a service says of a failure is stored without the key, unless the key is shorter than eight characters; a key with special characters, written in a rare form, may be removed only in part. A test takes made-up keys through every route of the backend and through two jobs whose calls a stand-in service refuses, the translation of a scene among them, and finds no piece of a key in the answers, the journal, the output, or the database's rows and files. Of a run's commands it gives only the start, and one kind of service answers the jobs.
- **Events.** The window learns of changes in the work from a stream of events, with no reload. After a break it connects again and gets the events it missed. Events older than seven days are removed each time the backend opens its database; the newest one always stays.
- **Backend.** The desktop shell starts it; it listens on this machine only and refuses requests without that start's token. Until the database in the chosen folder is open, it refuses what needs it. It serves the choice of the data folder, the model services and fields, the projects with their scenes, lines and facts, the corrections of the facts with the lines they touch, the check of the facts and the questions it opens, who narrates a scene, the translation of a scene, the control of a run and the events. The answer to a request refused for its form never repeats what was sent, and an unexpected error's text goes to the journal, not into the answer. At a stop it returns its jobs to the queue and closes the database, each under a time limit.
- **Desktop shell.** One copy of the program runs at a time. Closing the window stops the backend and the database in order, or by force when they hang; if the shell itself is killed, everything it started ends with it. When the backend ends by itself, the shell notices it and clears away what it left running. Tests run the whole program with a real PostgreSQL, close its window and kill its backend. Through a development bridge an agent can drive the window; a build for users does not hold the bridge.
- **Interface.** Four languages: English, Russian, Simplified Chinese and Korean; light or dark, as Windows is. The first screen asks for the data folder. "Work progress" shows the state and the counts of the newest run and why its jobs failed. It names the models that wait, with the reason, and the jobs in progress, and controls the run: start, pause, resume, stop. In "Settings" the user adds, checks and deletes model services, replaces a key and picks a model for each field. When the backend stops, the window says why and offers to start it again. The screens are plain; their design comes later.
- **Pages of projects.** "Projects" lists the projects; a project's page lists its scenes, with how many lines of each are translated and how many a person changed or accepted. A scene's page shows its lines, up to 200 at once, with the speaker, the original and the translation. There the user edits a line, starts the translation of the scene and sees how far it is, why it failed or what it waits for. The page also says who narrates the scene: in which person, and which character says "I"; the user can change it there. "Facts", opened from a project's page, shows the characters, terms and forms of address, and at each value who set it, a person or a model. There the user corrects a character's name, gender, manner of speech, note and description, a term's translation and note, and a form of address; a corrected value is then marked as set by a person, and so is a model's value the user confirms with "This is right". The user can also say that a character is a role, not one person, and take that back; a role has no gender. Of a term the user says whether it is a word for a person, which characters it is said of and in which scenes, or that it is said of none of them, and gives its forms by gender. After a save the page gives the number of lines the correction touches, with a link to them. "Corrections" on the same page lists the corrections that touch a line. A correction's page shows the values before and after and the lines, scene by scene, up to 200 at once; it says which of them are still translated by the earlier facts, and which of those a new translation keeps. "Decisions", opened from a project's page, checks the facts by a button and lists what they lack: characters with no gender, characters with no name in a language of the translation, words for people that are said of nobody or have no form for a gender, scenes with no narrator, and speakers who are not among the characters. Each question shows how many lines it is about, by language. The user answers there; whom a word is said of is chosen on the page of the facts, and a speaker is only listed. The project's page says when the facts changed after the last check.
- **User machine.** The part that stays on the user's machine checks the chosen data folder and remembers it. When the program starts, this part greets the data part by a request and follows its stream, as it would over a network, and tries again after a break. The state of this link is written to the journal; no screen shows it.
- **Processes.** Starting a program and stopping it with everything it started, in a package of its own. The database's server and the installer's build use it.
- **Installer.** `npm run build:installer` makes one setup file with the program, Node, PostgreSQL and the Visual C++ libraries. By its settings it installs Mythori into `%LOCALAPPDATA%\Mythori` for the current user, asks for no administrator's rights and no answers, speaks the same four languages and does not put an older version over a newer one. The build reads back what it made and fails when something is wrong. The setup file itself has not been tried yet: see [To do](#to-do).

What the program does not do yet:

- it takes in no new game and builds no patch: projects come only from an earlier project file, on Windows;
- the lines a corrected fact touches cannot be translated again by one press: the user translates their scenes again one by one; a correction that touches no line, such as one of who narrates a scene, is not listed in "Corrections";
- a character, a term or a form of address cannot be added or deleted, so the check's question about a speaker who is not among the characters has no answer yet;
- who narrates a scene is kept and asked about, but not yet told to the model that translates it;
- a translation gets no check but the two named under "Lines" above, and no rules of typography or of the game's engine are applied to it: the import tool only counts the lines that break the engine's rules;
- it translates one scene at a request, not a whole project, and only with the junior model: nothing uses the other four model fields yet;
- its user-machine part and its data part are linked, but no work goes over that link;
- it sets no time limit on some steps of opening the database, such as creating its files and updating its tables;
- a service's name and address cannot be changed in "Settings", though the backend can change them;
- a model field's temperature, limit of the answer's length, reasoning effort, service tier and number of calls at once can be stored, but "Settings" has no place for them; the number of calls at once has no effect yet.

## To do

The rest of the Foundation stage:

- [ ] the setup file on a clean Windows: install it, start the program, write down the file's size and the time of the first start
- [ ] a signature for the setup file, and updates of the program
- [ ] before anyone gets a build: the project's licence, and in the setup file the notices of all the third-party code it carries (now only those of Node and PostgreSQL)

The later stages:

- [ ] data and import of projects: the speed on large projects
- [ ] code over lines: line checks, typography, engine rules
- [ ] the translation pipeline: the steps before and after the translation of a scene
- [ ] extraction and build
- [ ] game watch
- [ ] the assistant
- [ ] accounts and the server: sign-in, teams, shared projects, roles
- [ ] the interface, built to its design
- [ ] the sandbox for the agent's Python scripts

## Development

You need:

- Windows, with npm and Node 24.21.0 as nodejs.org publishes it: the installer's tests put the program's files together around the Node that runs them, and take no other build of it;
- Rust, installed with rustup, for the shell;
- the Microsoft C++ Build Tools and WebView2, which Tauri needs on Windows (WebView2 ships with Windows 11); the installer's tests also take the Visual C++ libraries from the Build Tools;
- for the installer's tests: a system code page other than UTF-8 (the Windows setting "Beta: Use Unicode UTF-8 for worldwide language support" off). The test that needs it fails without it and says so;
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

To build the setup file, from the repository root:

```
npm run build:installer
```

It needs `cargo` on PATH, the Microsoft C++ Build Tools, exactly Node 24.21.0 as nodejs.org publishes it and, the first time, the internet. `CLAUDE.md` says where the setup file lies and when the build refuses to start.

The full list of checks, and where to run each of them, is in [CLAUDE.md](CLAUDE.md). Read it before the first Linux check (`npm run check:linux`): that check installs tools into the WSL distribution.

Every change goes through a pull request, and pull requests are kept small.
