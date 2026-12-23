# Agent Bundler: the Forge as a product (npm CLI + shared core)

Date: 2026-12-13. Status: draft for approval.

## Intent

The Forge (`/forge/` on ihorleleka.dev) composes Microsoft APM `apm.yml` setups
for one or more repositories and shares them as links. It stops at a download.
This turns it into a product, **Agent Bundler**, published as
`@ihorleleka/agent-bundler`: a CLI that takes a setup built on the website and
installs it for real, on a laptop or in CI, with APM doing the installing.

The web editor (Agent Bundler on `/forge/`) stays the visual editor. The CLI applies, checks, updates and
re-shares bundles from the terminal. It covers what APM does not do today:

- **Bundles across repositories.** APM works one project at a time.
- **Opening a shared setup.** APM cannot take a link or bundle file and write
  each repo's `apm.yml`.
- **Getting APM itself.** The CLI installs APM when it is missing.
- **One run for everything, including CI.** Install, trust and update every
  repo of a bundle in one command, unattended in CI.
- **Re-sharing after updates.** After APM updates packages, the CLI produces a
  new link carrying the newer versions.

A link is a snapshot. Bundles are not hosted anywhere; the CLI never fetches a
bundle from a server.

## Goals

1. `npx @ihorleleka/agent-bundler apply "<link | file>"` writes each repo's
   `apm.yml` and runs APM in each repo, after showing a review and asking.
2. Works unattended in CI with explicit flags, including installing APM and
   trusting MCP servers and executables.
3. Updates through APM (`apm update`) across all repos, then `share` produces a
   new link with the versions actually installed.
4. The website and the CLI share one implementation of the link format, bundle
   parsing, validation and review, living in the new repo; the portal consumes
   it as a git submodule.

## Non-goals (first release)

- A terminal editor (TUI) or a local copy of the web editor. The browser is the
  only editor.
- Hosted bundles, short links, or fetching a bundle by URL from a server.
- Cloning repositories a bundle names but the folder lacks.
- Rollback/history. The user's git is the undo; `apply` shows a diff first.
- Zip input. The site's zip contains `.agentbundle.yaml`; users pass that file.
- Scheduled or background auto-update. CI can schedule `update` itself.

## Anti-goals (failure even if it works)

- Trusting MCP servers or executables without an explicit flag, or because a
  `CI` variable is set.
- Writing outside the bundle root, or running anything from a bundle other than
  through APM (whose own trust gates still apply).
- Installing APM globally or via `curl | sh`, or running an unverified binary.
- The site and the CLI disagreeing on the link or bundle format.
- Network calls beyond the APM binary download and what APM itself does. No
  telemetry.

## Constraints

- Link format is fixed: `#b=1.<base64url(deflate-raw(bundle yaml))>`; unknown
  version is an error; 1 MB inflate cap; warn above 8,000 characters.
- Bundle format `.agentbundle.yaml` (`schemaVersion: 1`, `name`,
  `repositories[].name|path|apm`, unknown keys kept) as in
  `docs/superpowers/specs/2026-12-10-forge-design.md`.
- Repo paths: relative child paths only (`isSafeRepoPath`).
- Portal: static Astro site on Cloudflare Workers static assets, Node 24, strict
  CSP, `/forge/` JS budget 250 KB gzip. The core must stay framework-free.
- APM 1.0.0 is the version tested against (`apm install`, `update --yes`,
  `approve --all|--pending`, `lifecycle trust`, `install --trust-transitive-mcp`,
  `install --frozen`, `outdated`).

## Approaches considered

- **A. One package (chosen).** New public repo `ihorleleka/agent-bundler`, one
  npm package holding the shared core (moved from `src/forge/`) and the CLI.
  Built to JS for npm (Node will not strip types inside `node_modules`). The
  portal imports the core's TypeScript source from the submodule folder and
  Astro compiles it. One version, one test suite. Cost: the CLI package ships
  YAML/validation code, which it needs anyway.
- **B. Two packages (core + cli) in one repo.** Cleaner boundary, but two
  versions to keep in step and no consumer of `core` besides the portal.
- **C. Portal keeps its own copy, only the CLI is new.** Rejected: duplicates the
  link/bundle code the user wants shared via the submodule.

Picked by Ihor: A. Submodule over an npm dependency: Ihor's call.

## Design

### Naming

- Product name **Agent Bundler**. *(Ihor's decision.)* The web editor is
  Agent Bundler too (its visual editor), still served at `/forge/` (route
  unchanged so existing links keep working). Page title, headings and copy
  in `src/data/forge.ts` say Agent Bundler; "the Forge" stays only as the
  route and, optionally, the in-world sign/pad label. *(Route: Ihor's
  decision; sign label: Claude's call.)*
- Repo `github.com/ihorleleka/agent-bundler`, public, MIT; submodule folder
  `agent-bundler/`. *(Ihor's decision.)*
- npm package `@ihorleleka/agent-bundler`, bin `agent-bundler`, renamed from
  `@ihorleleka/agent-bundler` to match. *(Claude's call, confirm.)*
- The bundle file keeps its name `.agentbundle.yaml` and link format, since
  links already in circulation use it. *(Claude's call.)*

### Repository layout (new repo)

```
agent-bundler/
  src/core/      link.ts, paths.ts, types.ts, validate.ts, yaml-io.ts,
                 review.ts, zip.ts, index.ts   (moved from portal src/forge/)
  src/cli/       main.ts, commands/*.ts, apm.ts (find/install/run APM),
                 prompt.ts, output.ts
  tests/         node:test, *.test.mjs (core tests moved from the portal)
  dist/          build output (git-ignored, published)
```

- Same conventions as today: erasable TypeScript, `.ts` import extensions,
  tests run on the source with `node --test` (Node 24). Build with `tsc`
  (`rewriteRelativeImportExtensions`) to `dist/`. *(Claude's call.)*
- Runtime dependency: `yaml` only. Arguments via `node:util` `parseArgs`,
  prompts via `node:readline`. No other dependencies. *(Claude's call.)*
- `engines.node >= 20` for the published CLI (CompressionStream and `fetch`
  are global). *(Claude's call.)*
- `qr.ts` stays in the portal (web only).

### Core changes while moving

- `review.ts` no longer imports the portal's copy (`src/data/forge.ts`). Flags
  carry a `kind` code plus a default English label from the package; the
  review takes an optional copy object so the portal keeps its wording.
- Add a lockfile reader for `share --pin` (below).
- Otherwise behaviour is unchanged; existing tests move with the code and must
  pass unchanged except for import paths.

### Portal changes

- Submodule at `agent-bundler/` in the portal root. *(Claude's call.)* Portal
  code imports via a Vite/TS alias `@agent-bundler/core` → 
  `agent-bundler/src/core/index.ts`.
- Bare imports inside the submodule (`yaml`) resolve up to the portal's
  `node_modules`, so the portal keeps `yaml` as a dependency in the same major
  version range as the package. A portal test asserts the ranges match.
- `src/forge/` keeps only portal-specific code (`qr.ts`); `src/scripts/forge/`
  and the Svelte components switch imports.
- The `/forge/` page's install section shows the CLI command with the current
  share link filled in (`npx @ihorleleka/agent-bundler apply "<link>"`) next to
  the existing manual APM steps. Copy in `src/data/forge.ts`.
- Cloudflare build: verify first whether Workers Builds checks out submodules.
  If not, set the build command to
  `git submodule update --init --depth 1 && npm run build`. Record the result in
  `wiki/operations/deploy.md`. Update `wiki/components/forge.md` and
  `wiki/architecture.md`.

### CLI

Run from the **bundle root**: the folder that holds the repos (or the repo
itself for a single-repo bundle, `path: .`). `--root <dir>` overrides.

**Inputs** (`<source>`): a full `/forge/` URL or a bare `#b=1.…` / `b=1.…`
fragment; a path to a `.agentbundle.yaml` (any file name); or a path to an
`apm.yml`, treated as a one-repo bundle with `path: .`. Link text is untrusted.

Commands:

- **`apply <source>`**
  1. Decode and split the bundle. Validation errors stop here (exit 2).
  2. Print the review: repos, targets, packages, MCP servers, and every flag
     (runs a command, possible secret, plain http, local folder, unpinned,
     unreadable).
  3. Check each repo folder exists under the root and its real path (symlinks
     resolved) stays inside the root. Missing folders are listed and stop the
     run; no cloning.
  4. Show a per-repo diff of `apm.yml` (new / changed / unchanged).
  5. Ask once to proceed. Non-interactive without `--yes` refuses (exit 2)
     with a message naming the flag.
  6. Write each `apm.yml` and `.agentbundle.yaml` at the root (the snapshot
     `status` compares against).
  7. Ensure APM (below), then run `apm install --no-frozen` in each repo in
     order (the manifest just changed, so an existing `apm.lock.yaml` is
     updated by APM rather than refused under `CI`), passing through
     `--target` if given. Stop at the first failure unless `--keep-going`.
     *(Claude's call.)*
  8. Plain `http://` sources: the review flags them and `apply` stops (exit 2)
     unless `--allow-insecure` is given, which is passed to `apm install` as
     `--allow-insecure`. Neither `--yes` nor `--trust-all` implies it.
     *(Ihor's decision.)*
  9. Approvals are recorded **team-wide**, in each repo's `apm.yml`, by
     running `apm approve` (APM's default scope), so they can be committed.
     *(Ihor's decision.)*
     - Interactive: show APM's own `apm approve --pending` output for the repo
       and ask yes/no; yes runs `apm approve --all` for that repo. No parsing
       of APM's text. *(Claude's call.)*
     - `--trust-all`: before installing, `apm lifecycle trust` in repos that
       have a `lifecycle:` block (skipped otherwise); install with
       `--trust-transitive-mcp`; then `apm approve --all`.
     - If anything was approved, `apm install` runs again in that repo so the
       approved executables are deployed. *(Claude's call.)*
  10. Summary per repo: written, installed, approved, pending approvals,
      warnings.
- **`check [<source>]`**: validate and review without writing. With no source,
  reads `.agentbundle.yaml` at the root, else `./apm.yml`. Exit 2 on
  validation errors only; review flags are warnings. *(Claude's call.)*
- **`diff <source>`**: steps 1–4 of `apply`, nothing written.
- **`status`**: per repo, whether `apm.yml` still matches the snapshot in
  `.agentbundle.yaml` (YAML-equal, not byte-equal, **ignoring approval and
  lifecycle-trust records**, which `apply` itself writes), and `apm outdated`
  shown for information. A repo with no lockfile shows "not installed yet".
  Exit 1 on drift, else 0. *(Claude's call.)*
- **`update`**: `apm update` in each repo (`--yes` passed through for CI), then
  a reminder that `share --pin` makes a link with the new versions.
- **`share [--pin] [--open] [--base <url>]`**: read repo names/paths from
  `.agentbundle.yaml` (or treat the root as one repo with `./apm.yml`), read
  each repo's current `apm.yml`, assemble, encode, and print the link
  (base `https://ihorleleka.dev/forge/agent-bundler/`). Warns above 8,000 characters. `--pin`
  rewrites each git package's ref to the version recorded in that repo's
  `apm.lock.yaml` (prefer the tag, else the commit) in the shared copy only;
  files on disk are not changed. `--open` opens the link in the default
  browser. Never changes `.agentbundle.yaml`; only `apply` writes the
  snapshot. *(Claude's call.)*
  Approval and lifecycle-trust records are **stripped from the shared copy**
  by default, so a link never arrives with executables pre-approved;
  `--keep-approvals` keeps them. An incoming bundle that contains approval
  records gets a review flag ("pre-approved executables"). *(Claude's call,
  follows from team-wide approvals.)*
- **`apm [args…]`**: run the resolved APM binary (handy in CI after bootstrap).

Global flags: `--root`, `--yes`, `--trust-all`, `--allow-insecure`,
`--apm <path>`, `--no-color`,
`--help`, `--version`. Exit codes: 0 ok, 1 runtime/APM failure, 2 refused
(validation errors, missing folders, needs `--yes`).

CI example:

```
npx -y @ihorleleka/agent-bundler apply ./team.agentbundle.yaml --yes --trust-all
```

### Getting APM

1. `--apm <path>` if given; else `apm` on `PATH` if its version is at least the
   minimum (1.0.0); else a cached copy.
2. Otherwise download the pinned APM release asset for the platform from
   GitHub (`microsoft/apm`), verify its SHA-256 against checksums embedded in
   the package for that version, and keep it in the tool's cache
   (`%LOCALAPPDATA%\agent-bundler\apm\<ver>` on Windows, `$XDG_CACHE_HOME` or
   `~/.cache/agent-bundler/apm/<ver>` elsewhere). Never a global install, never
   an install script.
3. Honour `APM_RELEASE_BASE_URL` for mirrors (checksums still apply).
4. Unsupported platform or failed verification: stop with the manual install
   link.
5. Print once which APM is used and where it came from.

Bumping the pinned APM version is a package release (new checksums).

### Windows, macOS and Linux

Every command, including first-run APM installation, must work on Windows,
macOS and Linux. *(Ihor's requirement.)*

- APM bootstrap supports at least: Windows x64, macOS arm64 and x64, Linux
  x64 and arm64 (plus Windows arm64 if APM publishes it). Asset name,
  archive type (zip vs tar.gz) and executable name (`apm.exe` vs `apm`) per
  platform; extraction with Node built-ins only; executable bit set on
  macOS/Linux; macOS quarantine is not an issue for binaries fetched by Node,
  but verify.
- Processes are spawned without a shell (`spawn(file, args)`), so quoting
  and `.cmd`/`.exe` differences cannot change arguments. Link arguments
  contain `#`, which some shells treat as a comment: the docs show the link
  quoted, and `apply -` reads the source from stdin as a fallback.
- Paths built with `node:path`; comparisons for containment use real paths
  and are case-insensitive on Windows and macOS.
- `--open` uses `start` (via `cmd /c start ""`), `open`, or `xdg-open`.
- Cache folder per OS as in "Getting APM".
- CI in the new repo runs the full test suite on `windows-latest`,
  `macos-latest` (arm64), `macos-13` (x64) and `ubuntu-latest`, plus an
  end-to-end job per OS that runs the packed tarball via `npx` on a runner
  without APM: bootstrap downloads and verifies the real APM, then `apply`
  a two-repo fixture bundle with `--yes --trust-all` and checks `status`.

### Security

- Bundle content is untrusted: printed as text, never executed by this tool.
- Paths: `isSafeRepoPath`, plus real-path containment under the root.
- Trust only with `--trust-all`; `--yes` only skips the confirmation (`--trust-all` skips it too).
- The review is always printed, also in CI logs.
- Downloaded APM binary verified by embedded SHA-256.

### Testing

- Core tests move with the code and run in the package; the portal keeps its
  page/store/storage tests and a test that the submodule imports resolve.
- CLI tests use a fake `apm` executable placed first on `PATH` that records
  its arguments and can fail on demand; cover apply (interactive refusal,
  `--yes`, `--trust-all`), missing folders, symlink escape, `share --pin` with a
  fixture lockfile, `status` drift, APM discovery order and checksum failure
  (download stubbed).
- End-to-end on all three OSs in CI (above); manual once per release on
  Ihor's Windows machine with a real shared link.

### Publishing

- GitHub Actions in the new repo: test on push; on a `v*` tag, build and
  `npm publish --provenance --access public`. Versions 0.x semver.

### Order of work

1. Spike: does a Cloudflare Workers Build check out a public submodule?
   (throwaway branch).
2. Create the repo, move the core with its tests, decouple review copy.
3. Portal: add the submodule, switch imports, deploy a preview, check budget.
4. CLI commands and APM bootstrap.
5. Publish 0.1.0; add the command to the `/forge/` page and rename its copy to Agent Bundler; wiki updates.

## Discovered APM 0.39.4 formats

Read from real APM 0.39.4 runs (Windows, 2026-12-13: `apm init`, `apm lifecycle
init`, `apm install microsoft/apm-sample-package#v1.0.1
anthropics/claude-plugins-official/plugins/hookify`, `apm approve --all`,
`apm lifecycle trust`) and from the v0.39.4 source
(`src/apm_cli/security/executables.py`, `src/apm_cli/deps/lockfile.py`).
Rechecked with APM 1.0.0 (Windows, 2026-12-23): the same record and lock shapes.
Fixtures: `tests/fixtures/apm/plain.apm.yml` (before approving),
`approved.apm.yml` (after), `apm.lock.yaml`.

**Approval records in `apm.yml`** (`APPROVAL_KEYS`):

- `executables.allow`: `apm approve` writes
  `executables: { allow: { <package key>: { hooks: {<file>: sha256:…}, mcp: {<name>: sha256:…}, plugin: sha256:… } } }`.
- `allowExecutables`: the deprecated pre-0.37 name, still read by APM.
- Not approvals, kept: `executables.deny` (a restriction) and the
  `executables:` block itself. Its mere presence, even `executables: {}`,
  turns APM's approval gate on; without it APM deploys executables with no
  approval at all. So `stripApprovals` removes `allow` (and
  `allowExecutables`) but leaves `executables: {}`, so a shared link keeps the
  gate on and the receiver approves for themselves. For comparisons
  (`apply`'s plan, `status`) an empty `executables: {}` counts as absent, so
  approving locally never shows as drift.
- `apply` (unless `--trust-all`) writes every `apm.yml` with the gate on
  (`ensureGate`), adds it to an unchanged `apm.yml` that lacks it ("gate
  added"), leaves the bundle's approval records out unless `--keep-approvals`,
  and keeps the repository's own on-disk `executables.allow` /
  `allowExecutables` entries when it rewrites a changed `apm.yml`
  (`carryApprovals`, the on-disk entry wins a key both have).
- **Lifecycle trust is not in `apm.yml`.** `apm lifecycle trust` writes
  `~/.apm/scripts-trust.json` (`{ version: 1, projects: { <absolute apm.yml
  path>: <sha256 of the lifecycle block> } }`), per machine. There is
  nothing to strip from a link for it.

**Lifecycle steps** (`lifecycle:` with the events `pre-install`,
`post-install`, `pre-update`, `post-update`, `pre-uninstall`,
`post-uninstall`, `pre-compile`; steps of type `command` or `http`, `run` an
alias for `command`/`bash`, `timeout` for `timeoutSec`) are validated by the
core and flagged in the review. Since trust is per machine and APM runs no
step without it, `apply` decides per repository before the first install:
`--trust-all` trusts without asking; in a terminal without `--yes` it prints
the steps and asks (default No); otherwise (`--yes`, CI) it skips them with a
note, and the summary's `Lifecycle` column records `trusted`, `skipped`,
`failed` or `-`. This replaces the earlier rule that only `--trust-all` ran
`apm lifecycle trust`.

**Lock fields used by `pinFromLock`** (`apm.lock.yaml`, `lockfile_version: '4'`):
`dependencies[]` entries with `repo_url` (`owner/repo`), `host` (default
`github.com`), `virtual_path` (sub-path packages), `resolved_commit`,
`resolved_ref` (the ref as written in `apm.yml`, so it may be a tag, a branch
or a commit), `resolved_tag` (set for semver-range refs), `source`
(`local`/`registry` entries are skipped). The lock does not say whether
`resolved_ref` is a tag or a branch: `resolved_tag` wins, then `resolved_ref`
when it looks like a version (`v1.2.3`, `1.2`), else `resolved_commit`.
Manifest entries match lock entries on `host/repo_url[/virtual_path]`, case
folded, ignoring `.git`, scheme and user part.

## Left to the builder

- Exact APM release asset names; the lockfile fields used for `--pin`, and
  the exact `apm.yml` keys APM writes for approvals and lifecycle trust (read
  them from APM 0.39.4 output).
- Diff rendering and colour.
- How the alias is wired (Vite `resolve.alias` + `tsconfig` `paths`).

## Calls made by Claude (check these)

- npm package and bin renamed to `@ihorleleka/agent-bundler` / `agent-bundler`.
- `.agentbundle.yaml` file name and link format unchanged.
- "Forge" kept only as the route and in-world sign label.
- Node >= 20 for the CLI; `yaml` the only dependency.
- No zip input, no cloning, no rollback in the first release.
- `--trust-all` separate from `--yes`; never implied by `CI`.
- APM fetched as a pinned, checksum-verified binary into a user cache.
- `share --pin` changes the link only, not files on disk.
- Repos that are missing stop `apply` rather than being skipped.
- `apply` installs with `--no-frozen`; trust lifecycle before install,
  approve after, then reinstall if anything was approved.
- Interactive approval shows APM's output and asks yes/no per repo.
- `status` ignores approval/trust records, exits 1 on drift; `check` fails
  only on validation errors.
- `share` strips approval records by default (`--keep-approvals`); incoming
  approvals are flagged.
- Links can also be read from stdin (`apply -`).
