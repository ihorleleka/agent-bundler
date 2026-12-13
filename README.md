# Agent Bundler

Agent Bundler applies, checks, updates and shares [APM](https://github.com/microsoft/apm)
agent bundles: one `.agentbundle.yaml` file, or one link, that sets up the agent
dependencies of several repositories. The link comes from the web editor at
<https://ihorleleka.dev/forge/> or from `agent-bundler share`.

It writes each repository's `apm.yml`, then runs APM to install it. If APM is not
installed, the tool downloads the pinned release (0.39.4), verifies its SHA-256 and
keeps it in a cache folder. Nothing is installed globally.

## Use

Run it from the folder that holds your repositories. Quote the link: `#` starts a
comment in bash and zsh, and an unquoted link loses its bundle.

```sh
npx @ihorleleka/agent-bundler@latest apply "https://ihorleleka.dev/forge/#b=1...."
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
| `-y`, `--yes` | Do not ask for confirmation |
| `--trust-all` | Trust lifecycle scripts, transitive MCP servers and executables |
| `--allow-insecure` | Allow plain `http://` sources |
| `--apm <path>` | Use this APM binary |
| `--target <name>` | Target to install for (repeatable) |
| `--keep-going` | Continue after a repository fails |
| `--pin` | `share`: use the versions recorded in `apm.lock.yaml` |
| `--open` | `share`: open the link in the default browser |
| `--base <url>` | `share`: base URL of the link (default `https://ihorleleka.dev/forge/`) |
| `--keep-approvals` | `apply`: keep the bundle's approval records; `share`: keep them in the link |
| `--no-color` | Plain output |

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
`--allow-insecure`.

## Security

- A bundle or link is untrusted text. It is printed and validated, never executed by
  this tool, and the review is always printed, also in CI logs.
- `--trust-all` approves lifecycle scripts, transitive MCP servers and executables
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
