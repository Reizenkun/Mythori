# mythori

mythori translates games, visual novels first, with language models: it unpacks a game's text, translates it, checks it and builds a patch the player installs.

State: there is no product code yet.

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
| Interface | Svelte 5, Tailwind CSS, Vite; four interface languages from the start |
| Backend | ElysiaJS; routes and a stream of events (SSE), no WebSocket |
| Database | drizzle ORM on PostgreSQL, one schema for the local mode and the server; locally a built-in database the program starts itself |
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

Do not build on these as if they were settled:

- the runtime inside the application: Node or Bun;
- which built-in database runs locally;
- where Mastra is used.

## Checks

There are no commands yet: they are written here when the packages appear. The tools are chosen: Biome for lint and format, `tsc` and `svelte-check` for types, `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test` for Rust.
