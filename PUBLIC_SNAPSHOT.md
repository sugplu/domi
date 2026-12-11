# This copy

Made from commit `306773c75906c5b3cc6b47c0eb619164763a2be1` of Domi's private repository (committed 2026-12-10T21:37:56-08:00), as one fresh commit.
The private history, and the working notes in it, are not published.

- **The same, byte for byte, as that commit:** everything in `src/`, `public/`, `scripts/` and `test/`, and
  `package.json`, `package-lock.json` and `vitest.config.js`.
- **Left out:** the internal working notes: a hand-over file at the top and the `docs/` folder.
- **Changed:** `wrangler.jsonc` (the account's KV namespace id and two internal comments taken out, nothing
  else), `README.md` (an introduction for the public added, references to the internal notes taken out), `.gitignore`
  (keeps `.dev.vars.example`).
- **Added:** `LICENSE`, `LICENSES/Unicode-3.0.txt`, `NOTICE.md`, `SECURITY.md`, `SELF-HOSTING.md`,
  `wrangler.example.jsonc`, `.dev.vars.example` and this file.

## Check it against the live site

- https://domi.dominares.org/health shows `"sha"`, the commit the live Worker was deployed from. When it is
  `306773c`, the live site was built from the same commit as this copy.
- https://domi.dominares.org/code lists every file the site serves, with its SHA-256, and re-hashes them in
  your browser. `public/code.json` here is the same list, and `node scripts/integrity.mjs --check` re-hashes
  `public/` in this copy.
- What nobody can prove from outside is which code the server runs: the files your browser is given can be
  checked one by one, the Worker behind them cannot.
