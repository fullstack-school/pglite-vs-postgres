# The six agent runs

Each `runN` folder is what one fresh Claude Code run left behind: `claude -p` 2.1.358 with `claude-opus-5-6`, on
2026-12-29, given [`prompt.md`](prompt.md) in an empty folder. `reply.md` is its last message, word for word. Lock files
and `node_modules` are left out.

The prompt asks for tests on PGlite. All six suites test the app: they send HTTP requests to its server and call its
claim function. All six replies say PGlite runs one connection at a time, and that the run also checked the code once on a real
Postgres, with a script it didn't leave in the project.

`npm run agents` copies each run, plants one bug in its source and runs its own tests on PGlite and on Postgres.
