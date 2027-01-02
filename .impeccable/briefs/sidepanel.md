# CMspark workspace and side panel

Use **Operate** mode with [Impeccable 4.13.22](https://github.com/pbakaus/impeccable/tree/skill-v4.13.22)
from `.agents/skills/impeccable` at `0e1a11e3f501388468b5d9949534f95a45dbb554`.
Install into Codex's skill directory. Keep the repository's Grok workflow independent.
Run `DO_NOT_TRACK=1 ~/.codex/skills/impeccable/scripts/impeccable detect --json --changed`
on the working tree. This project uses a manual check and requires no global hooks.

## Job

A person in Chrome needs to resume a conversation, decide what is due, check a suggestion
against the source, or start a meeting. Keep these paths readable while doing real work.
Use [the design contract](../../DESIGN.md), the local Mini artwork, system fonts and existing
SVG components. Keep the bundle free of runtime font or icon downloads.

## Checks

- Verify 320, 390, 760, 1000 and 1440 px widths, light and dark modes and reduced motion.
- Check the actual DOM with `test-workspace-appearance.py` and `test-settings-pages-ui.py`.
  Test menu focus restoration, Chinese IME, the conversation draft and unsaved settings.
- Check Quick Chat using `companion/scripts/test-summoner-workspace-ui.py`.
- Keep the level switcher, permission review, pending requests, and stop actions reachable.
  Distinguish connection state and recording state with both text and color.
