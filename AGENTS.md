# Repository instructions

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, verification, and
formatting. [docs/README.md](docs/README.md) maps modules to their code,
documentation, and tests.

## Git

- This checkout is a personal copy. Remote `origin` (`jalbarrang/ohmygame`) is
  where work is pushed; remote `upstream` (`WhiteTowerAI/ohmygame`) is the
  upstream project I do not contribute to. Never open PRs against `upstream`
  and never push to it.
- Commit straight to whatever branch is checked out. No contribution branches,
  no `dev` target, no PR templates: this is not the contributor workflow.

## Changes and verification

- Match existing style and keep unrelated formatting cleanup in a separate commit.
- Update relevant documentation when public behavior or file contracts change.
- Follow [compatibility](docs/compatibility.md) when changing stored data or a
  public contract: migrate where it loads, never overwrite what you can't
  read, and mark compatibility code with when it goes.
- `README.md` is the source for `README.zh-CN.md` and `README.ja.md`. Update
  all three together, keeping sections, media, and links aligned; say so in the
  commit message if a translation's wording must follow later.
- Add new UI text to both `src/renderer/locales/en.ts` and `zh-CN.ts` together,
  and keep text sent to the agent in English. See
  [UI languages](docs/ui-languages.md).
- Use the [checks guidance](CONTRIBUTING.md#make-and-check-your-change) for the
  change type. Record skipped checks and manual validation still needed.
- Extend existing tests and guides before adding new ones. Follow
  [focused tests and documentation](CONTRIBUTING.md#keep-tests-and-documentation-focused)
  before removing either.
