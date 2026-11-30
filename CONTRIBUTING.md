# Working in this copy

This is my personal copy of OhMyGame: no issues to triage, no PR workflow, no
branch conventions. This guide keeps only what is useful here: how to start the
app, what to run before committing, and how the internals are configured.

See the [documentation index](docs/README.md) for module guides.

## Start local development

Install Git, Bun 1.4.2 or newer, and Node.js 22.19 or newer, including npm.
CI pins Bun 1.4.2 and Node.js 22.19.0. Use those versions when investigating a
difference between local checks and CI.

```bash
bun install --frozen-lockfile
bun run dev            # web renderer + local daemon
# or
bun run dev:desktop    # Electron app + local daemon
```

For browser development, open <http://127.0.0.1:43120>. Vite forwards API
requests to the daemon at `127.0.0.1:43110`.

No `.env.local`, Supabase setup, cloud repository access, or model credentials
are needed to start the app and work on its interface or run the public checks.
Development on localhost uses a local debug account when either Supabase value
is missing. Click **Sign in** to use it. Local publishing builds the game and
serves a temporary snapshot in Community while the daemon runs.

New installations show three steps: welcome, AI connection, and optional creative
tools. OhMyGame (Pi) is enabled by default and needs a model provider; an installed
coding agent CLI can also supply the conversation model. Choose the default model
on the connection screen and click **Next**. The final screen connects image,
video, 3D, and audio providers; **Start creating** enters without requiring media setup.
**Skip and start** on the connection screen enters without a language model.
Providers and models can also be set up in **Settings → Providers & Models**, and
coding agent CLIs in **Settings → Agents**. Public tests use fixtures and simulated
providers.

Bun installs dependencies and runs the build/test toolchain. The standalone
daemon and pinned plugin preparation use Node; desktop development runs the
daemon with Electron's Node. Game workspaces retain their own package-manager
choices. See [runtime.md](docs/runtime.md) for these boundaries.

### First-start preparation and common problems

- The development commands prepare pinned plugins and examples under `.runtime/`.
  First startup needs network access to GitHub and package registries; prepared
  resources are reused on later starts.
- Plugin preparation is required, including before running tests. It also extracts
  the locked npm packages to `.runtime/preinstalled-plugin-sources/` for integration
  tests; edit plugins in `ohmygame-plugins`, not in this generated directory.
  If its download or checksum check fails,
  check the connection and run `bun run prepare:preinstalled-plugins` again.
- Example preparation clones and builds a separate repository using npm. A
  failed preparation reports unavailable examples; retry with
  `bun run prepare:examples` when the connection or npm setup is fixed.
- Browser development uses fixed ports. Stop another local instance if either
  port is occupied. Desktop development chooses a free daemon port.
- Browser development does not provide Electron's `game_use` playtest tool.
  Use `bun run dev:desktop` for desktop windows and agent playtesting.

For local multiplayer games, the agent can call `multiplayer_setup` to start a
daemon-owned Colyseus backend and write its SDK/configuration into the game.
Local validation needs no cloud deployment. See [multiplayer integration](docs/multiplayer.md)
for two-player testing, supported game rules, and the separate public publishing requirements.

Browser development stores project data under `.data/`. Desktop development
uses the app's user-data directory. Set `OHMYGAME_DATA_DIR` and
`PI_CODING_AGENT_DIR` to separate temporary directories when a manual test needs
isolated projects and agent settings. Neither directory belongs in a commit.

## Make and check your change

Use the [module map](docs/README.md#where-to-change-things) to find related
code, documents, and tests. Update public behavior documentation when your
change affects it. A change to stored data or a public contract follows the
[compatibility rules](docs/compatibility.md).

[CHANGELOG.md](CHANGELOG.md) is written during release preparation, so ordinary
changes do not need an entry.

| Change                                    | Local verification                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Documentation only                        | Check local links, examples, and formatting; run `git diff --check`. Application builds and tests are optional locally.                      |
| Application behavior, dependencies, or CI | Run the public checks below. Add or update tests for new behavior and bug fixes; use a focused test while developing.                        |
| UI or desktop behavior                    | Run the public checks and exercise the affected flow in the browser or Electron as appropriate.                                             |
| Plugin instructions or examples           | Check the relevant package/file contract and try the affected workflow in a project. If host behavior changes, run the public checks too.   |
| Cloud publishing integration              | Run the public checks and note any cloud verification still needed; the remote contract checks need cloud access this copy does not have. |

For changes that need the public checks, run:

```bash
bun run prepare:preinstalled-plugins
bun run changelog:check
bun run typecheck
bun run lint
bun run test
bun run build:renderer
bun run test:node-runtime
```

For example, run a focused suite with `bun run test -- test/preview.test.ts`.
`bun run lint` runs oxlint with the rules in [.oxlintrc.json](.oxlintrc.json)
and fails on warnings. To turn a rule off, do it there with a comment saying
why, rather than with inline disable comments.
It then runs `bun run lint:styles`, which counts the colours, font sizes,
weights, radii, shadows and z-indexes the renderer's stylesheets write out
instead of reading the tokens in
[src/renderer/ui/tokens.css](src/renderer/ui/tokens.css). A file may not add
any beyond [the baseline](scripts/style-values-baseline.json); when a change
moves styles onto the tokens, run `bun run lint:styles --update` to lock the
lower counts in. Last, `bun run lint:icons` does the same for icons given a
numeric `size` instead of `size="xs" | "sm" | "md" | "lg"` from
[src/renderer/icons.ts](src/renderer/icons.ts), against
[its baseline](scripts/icon-sizes-baseline.json). Import icons from that file;
lint rejects `@solar-icons` imports anywhere else.
`test:node-runtime` builds the host and player before checking Node startup, so
this sequence covers the full application build without building them twice.
[CI](.github/workflows/ci.yml) runs the same checks on Ubuntu, macOS, and
Windows. Run `bun run test -- --shard=1/2 --config=vitest.windows.config.ts`
locally (then `2/2`) to use the Windows sharding strategy. When a test cannot
hold on one platform, skip only the assertion that does not apply there, as the
file permission checks do on Windows.

Remote publishing contract tests in `test/publish.test.ts` skip when the private
cloud repository or its dependencies are unavailable, which is expected here. A
passing public suite does not verify the hosted service. See
[cloud integration](#cloud-integration).

### Keep tests and documentation focused

- Extend an existing test or guide before adding one. Merge tests only when
  they share setup and inputs at the same boundary, and keep every assertion.
- Before removing a test, name the remaining test that guards its behavior or
  state that the behavior is no longer supported. A passing suite or unchanged
  line coverage is not proof; `bun run test:ablation` injects known faults and
  reports which test groups catch them. Diagnose or quarantine slow and flaky
  tests rather than deleting them or adding retries.
- Keep each rule in one guide and link to it from indexes and summaries. Put
  run-specific counts and logs in the commit message. Translations and shipped
  agent instructions have their own readers, even when the wording is similar.
- AI can propose duplicates and merges; the evidence above and review decide.

## Formatting

Match the surrounding style when editing an existing file and keep formatting
changes limited to the parts you touch. The repository has not been fully
formatted with oxfmt; whole-file checks are not required for existing files.

Use the repository's oxfmt configuration for new supported files:

```bash
bunx --bun --no-install oxfmt --check <new files>
```

Keep broad formatting cleanup in a separate commit. CI does not enforce
repository-wide formatting.

## Configuration

Local development works with the defaults above. Use [.env.example](.env.example)
as a reference when an integration needs configuration; put only the settings
you need in an ignored `.env.local` and restart development after changing them.

### Sign-in (Supabase)

To test real authentication, use a Supabase project with Google, GitHub, and
Email Auth enabled. Add the renderer URL to its allowed redirect URLs and set
these public values:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_your-key
```

Configuring both values disables debug sign-in and local debug publishing.
Production builds never enable the debug fallback. Real cloud publishing also
requires a matching Cloud API deployment.

For desktop OAuth, allow `http://127.0.0.1:*/auth/callback/**`. The app opens
the system browser and receives the result through a temporary loopback server.

Email sign-in sends a one-time code instead of a link, so it works in the
desktop app without a redirect. Edit the project's **Confirm signup** and
**Magic Link** email templates to show `{{ .Token }}` in place of the link:
Supabase sends the first to a new address and the second to an existing
account. The first code for an address
creates its account; Supabase links it to a Google or GitHub account with the
same verified address. Supabase's built-in mailer sends only a few emails an
hour, so set up custom SMTP before real users sign in with email.

### Cloud integration

The Community website and hosted Publish service are in
[`ohmygame-cloud`](https://github.com/WhiteTowerAI/ohmygame-cloud), which is
currently private. This copy does not use it; the public client contract is
[src/shared/publish-v1.ts](src/shared/publish-v1.ts) and
[free cloud models](docs/free-cloud-models.md) documents the model/quota boundary.

If you have access, point the client at your local or preview Cloud API:

```dotenv
CLOUD_API_URL=http://127.0.0.1:43130
```

Cloud setup and the server contract are in that repository's
[`docs/publish-v1.md`](https://github.com/WhiteTowerAI/ohmygame-cloud/blob/main/docs/publish-v1.md).
Remote contract tests use an adjacent `ohmygame-cloud` checkout with its
dependencies installed, or a checkout selected by `OHMYGAME_CLOUD_ROOT`.
Without one they skip.

### Projects, proxies, and desktop packaging

- Removing a project that uses an existing workspace folder never deletes
  that folder.
- Network defaults to Direct. Select Automatic in **Settings → Network** to
  honor `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` (either case), or select Manual
  to set a proxy URL. Local traffic bypasses the proxy. See
  [network proxy](docs/runtime.md#network-proxy).
- The desktop app manages its own authenticated daemon; the renderer has no
  Node.js access.
- Signing, hosted update feeds, and release credentials come from upstream.
  See [desktop releases](docs/desktop-releases.md).

## Security and license

Report security issues privately using [SECURITY.md](SECURITY.md).
Changes to this copy stay under the [Apache License 2.0](LICENSE).
