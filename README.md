# Agent Bundler

Agent Bundler applies, checks, updates and shares [APM](https://github.com/microsoft/apm)
agent bundles: one `.agentbundle.yaml` file, or one link, that sets up the agent
dependencies of several repositories. The link comes from the web editor at
<https://ihorleleka.dev/forge/agent-bundler/> or from `agent-bundler share`.

It writes each repository's `apm.yml`, then runs APM to install it. If APM is not
installed, the tool downloads the pinned release (1.0.0), verifies its SHA-256 and
keeps it in a cache folder. APM itself is never installed globally.

## Install

Nothing needs installing: `npx @ihorleleka/agent-bundler@latest <command>` runs the latest
release every time. To have the command on your PATH instead, install it globally:

```sh
npm install -g @ihorleleka/agent-bundler
agent-bundler --help
```

npm links an `agent-bundler` command into its global bin folder, so it runs by name, with
no `npx`. If the shell cannot find it, add the folder printed by `npm prefix -g` (and its
`bin` subfolder on macOS and Linux) to your PATH. Update with the same install command, or
`npm update -g @ihorleleka/agent-bundler`. Every example below also works as
`agent-bundler <command>` once it is installed.

An installed copy tells you when a newer release exists: after a command finishes, a
terminal shows a line like the one below, with the update command ready to copy.

```text
agent-bundler 0.2.0 is out of date; 0.3.0 is available. To update, run:
  npm install -g @ihorleleka/agent-bundler@latest
```

It asks the npm registry (`registry.npmjs.org`) for the latest version at most once a day,
alongside the command, and sends nothing but the request itself. It stays silent under
`npx`, in CI, when stderr is not a terminal, for `agent-bundler apm`, and when the
registry cannot be reached. To switch it off, set `NO_UPDATE_NOTIFIER=1` or
`AGENT_BUNDLER_NO_UPDATE_CHECK=1`.

## Use

Run it from the folder that holds your repositories. Quote the link: `#` starts a
comment in bash and zsh, and an unquoted link loses its bundle.

```sh
npx @ihorleleka/agent-bundler@latest apply "https://ihorleleka.dev/forge/agent-bundler/#b=1...."
```

If quoting is awkward, pass the link on standard input (with or without the
quotes around it):

```sh
echo '<link>' | npx @ihorleleka/agent-bundler@latest apply -
```

Standard input then holds the link, so `apply -` asks its question on the
terminal itself (`/dev/tty`, or the console on Windows). Where there is no
terminal, such as CI, it refuses unless you pass `--yes`.

`apply` prints a review of what the bundle pulls in, shows what would change in each
`apm.yml`, asks once, then writes and installs. If the review could not read a
manifest (for example a YAML alias bomb), `apply` refuses without a terminal, even
with `--yes`; in a terminal it asks a separate question naming that risk. The repository folders must already
exist under the root; nothing is cloned.

## Pairs well with

- The [web editor](https://ihorleleka.dev/forge/agent-bundler/) on the portal composes a bundle in your browser, keeps a library of them, and shares one as the link that `apply` takes. Its `wiki-superpowers` sample is a ready bundle.
- [Local RAG Wiki](https://github.com/ihorleleka/Local-Rag-Wiki) is an APM package a bundle can install in every repository: a small searchable wiki that agents read before they decide and update when contracts change. Bundles and the wiki complement each other: one sets up the agents, the other gives them the project knowledge.

## Lifecycle steps

An `apm.yml` may declare lifecycle steps that APM runs on its own events:
`pre-install`, `post-install`, `pre-update`, `post-update`, `pre-uninstall`,
`post-uninstall` and `pre-compile`. A step is a `command` (`command:`, with an
optional Unix variant `bash:`; `run:` is an alias for both) or an `http` call
(`url:`, which must be `https://` and carry no user name or password). Without
`type:`, a step with `url:` is `http`, any other a `command`. `timeoutSec:`
(alias `timeout:`) must be a positive number. A malformed step is a validation
error, so `apply` refuses the bundle.

APM runs a repository's steps only after `apm lifecycle trust` there. Before the
first install, `apply` decides that per repository with steps:

- In a terminal, without `--yes`, it prints them (`post-install: runs <command>`,
  `post-install: calls <url>`) and asks `Trust these lifecycle steps for <name>?`
  (default No).
- With `--trust-all` it trusts them without asking.
- Otherwise (`--yes`, or no terminal) this run does not trust them: the
  repository is installed anyway, and a line says so. APM still runs the steps if
  this machine trusted this exact block before; to trust them, re-run with
  `--trust-all` or run `agent-bundler apm lifecycle trust` in that repository.
  `--yes` never answers this question.

The summary's `Lifecycle` column says `trusted`, `skipped` (not trusted by this run), `failed` (the trust
failed, so the repository was not installed) or `-` (no steps).

## Commands

| Command | What it does |
| --- | --- |
| `apply [source]` | Write each repository's `apm.yml` and install it with APM |
| `check [source]` | Validate a bundle and list what it pulls in; writes nothing |
| `diff [source]` | Show what `apply` would change; writes nothing |
| `status` | Does each `apm.yml` still match `.agentbundle.yaml`; shows `apm outdated` |
| `update` | Run `apm update` in each repository |
| `share` | Print a link to the repositories as they are now |
| `apm <args...>` | Run the APM this tool uses, arguments passed unchanged |

A source is a share link (quoted), a `.agentbundle.yaml`, an `apm.yml`, or `-` for stdin.

Exit codes: `0` ok, `1` runtime or APM failure (or `status` found drift), `2` refused
(invalid bundle, missing folder, confirmation needed, insecure source).

## Flags

| Flag | Meaning |
| --- | --- |
| `--root <dir>` | Folder the repositories live under (default: current folder) |
| `-y`, `--yes` | Do not ask for confirmation (lifecycle steps are skipped unless `--trust-all`) |
| `--trust-all` | Trust lifecycle steps, transitive MCP servers and executables without asking; also skips the write-and-install confirmation |
| `--allow-insecure` | Allow plain `http://` sources |
| `--apm <path>` | Use this APM binary |
| `--target <name>` | Install for this target (repeatable); one missing from `targets:` stays personal to you (see below) |
| `--keep-going` | Continue after a repository fails |
| `--pin` | `share`: use the versions recorded in `apm.lock.yaml` |
| `--open` | `share`: open the link in the default browser |
| `--base <url>` | `share`: base URL of the link (default `https://ihorleleka.dev/forge/agent-bundler/`; links to the older `https://ihorleleka.dev/forge/#b=…` still open) |
| `--keep-approvals` | `apply`: keep the bundle's approval records; `share`: keep them in the link |
| `--no-color` | Plain output |

### Targets: team or personal

`targets:` in `apm.yml` lists what the team uses. Since APM 1.0.0, a `--target` that is not
in that list is a personal harness in a git checkout: its files are git-ignored and never enter
`apm.lock.yaml`, so teammates do not get them. To share a target, add it to `targets:` in the bundle.

### MCP placeholders

APM 1.0.0 refuses `<VAR>` in an MCP server's `env`, `headers`, `args` or `url`. `check` and
`apply` report it before anything is written; write `${VAR}` instead.

## CI

```sh
npx -y @ihorleleka/agent-bundler@latest apply ./team.agentbundle.yaml --yes --trust-all
```

In GitHub Actions:

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 24
- run: npx -y @ihorleleka/agent-bundler@latest apply ./team.agentbundle.yaml --yes --trust-all
```

`--yes` only skips the question. Without a terminal and without `--yes`, `apply`
refuses with exit code 2. Neither `--yes` nor a `CI` variable implies `--trust-all` or
`--allow-insecure`, so in CI lifecycle steps are skipped unless you pass `--trust-all`.

## Security

- A bundle or link is untrusted text. It is printed and validated, never executed by
  this tool, and the review is always printed, also in CI logs.
- `--trust-all` trusts lifecycle steps and approves transitive MCP servers and executables
  declared by the bundle. Use it only for bundles you trust.
- Executables need an approval in each repository. Without `--trust-all`, every
  `apm.yml` that `apply` writes has APM's approval gate on (`executables: {}` is added
  when the bundle has no `executables:` block, since APM asks nothing without it), and
  an unchanged `apm.yml` that lacks the gate gets it added ("gate added").
- Approval records arriving in a bundle or link (`executables.allow`,
  `allowExecutables`) are left out, with one line per repository saying so, unless
  you pass `--trust-all` or `--keep-approvals`. Approvals already in a repository's
  own `apm.yml` are kept when `apply` rewrites it. Records hidden behind YAML aliases
  cannot be left out, so `apply` and `share` refuse such a manifest unless you pass
  `--keep-approvals`.
- After installing, the summary says `approved` only when the repository has approval
  records of its own; `none needed` when the gate is on and nothing waits.
- APM before 0.40.3 could show only the first command of a hook file when asking for approval.
  If you approved packages with an older APM, run `agent-bundler apm approve --list` in each
  repository, read those hook files, and `agent-bundler apm deny <package>` any you do not trust.
- `--allow-insecure` lets APM fetch from plain `http://` sources, which can be
  tampered with in transit. Without it, `apply` refuses such a bundle.
- Repository paths must stay inside `--root`, symlinks resolved.
- The downloaded APM is checked against a SHA-256 embedded in this package.
  `APM_RELEASE_BASE_URL` can point at a mirror; checksums still apply.
- Links from `share` leave out approval records, so a link never arrives with
  executables pre-approved. `share` refuses a bundle over 1 MiB, the most a link
  may unpack to.

## Platforms

Windows x64, macOS arm64 and x64, Linux x64 and arm64. Node 20.12 or newer (the first Node 20 with
`deflate-raw` compression streams, which links use). The test
suite and an end-to-end run (downloading the real APM and applying a two-repository
bundle) run on all of them in CI.

## License

MIT
