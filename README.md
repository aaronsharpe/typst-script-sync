# typst-script-sync

A small VSCode extension that keeps a markdown speaker-script, a Typst slide
deck, and the Tinymist live preview in sync as you scroll, click, or move
the cursor in any of them.

## What it does

Convention: any markdown heading formatted `## N. ...` is the script section
for slide `N` (1-based, in PDF page order). Skipped numbers are fine — they
correspond to slides you don't script (title slide, outline slides,
divider slides).

Then, with `script.md`, `main.typ`, and the Tinymist preview all open:

- **Cursor in `script.md`** → Tinymist preview jumps to slide `N`, and the
  cursor in `main.typ` jumps to the matching `==` heading.
- **Cursor in `main.typ`** → markdown cursor jumps to the matching `## N.`
  heading.
- **Scrolling the rendered markdown preview** (`Ctrl+K V`) → drives the
  markdown editor's viewport, which drives the Typst preview and `main.typ`
  cursor.
- **Clicking the slide title in `main.typ`** → Tinymist's own native sync
  scrolls the preview (this is built-in to Tinymist, not us).

## Slide map

The extension parses your `.typ` file to count slide-producing constructs,
in this order, skipping let-block bodies:

- `^==\s` headings
- `^#slide(` calls
- `^#NAME\b` references where `NAME` is a `#let NAME = [ ... ]` whose body
  contains a `==` or `#slide(` (e.g. Touying-style `#outline-slide`).

Slide `N` corresponds to the `Nth` such construct.

If your deck uses `config-common(handout: true)` (one PDF page per slide),
slide-number == page-number == `## N.` in the script. If you use multiple
subslides per slide via `#pause`, sync will jump to the first subslide of
each slide.

## Requirements

- The [Tinymist](https://marketplace.visualstudio.com/items?itemName=myriad-dreamin.tinymist)
  VSCode extension installed and a Typst preview open on your slide deck.
- Slide deck rendered as one PDF page per slide.

## Settings

| Setting | Default | Notes |
|---|---|---|
| `typstScriptSync.autoSync` | `true` | Master switch. |
| `typstScriptSync.debounceMs` | `150` | Bump if rapid scrolling thrashes. |
| `typstScriptSync.headingPattern` | `^#{1,6}\s+(\d+)\.` | Capture group 1 is the slide number. |
| `typstScriptSync.typstFile` | `""` | Override; otherwise auto-detects a `.typ` next to the markdown. |
| `typstScriptSync.verbose` | `false` | Per-event logging in the output channel. |

## Commands

- **Typst Script Sync: Sync preview to current heading** — manual one-shot.
- **Typst Script Sync: Toggle auto-sync on cursor move**.
- **Typst Script Sync: Show diagnostics** — prints active preview tasks,
  resolved `.typ`, parsed slide map, current settings.

## Install

From a packaged `.vsix`:

```sh
# Standard route (needs Node 20+):
npx @vscode/vsce package

# Or, on older Node, use the bundled fallback packager:
python3 build-vsix.py

code --install-extension typst-script-sync-*.vsix
```

Or run from source: open this folder in VSCode and press `F5` (uses the
`Run Extension` launch config in `.vscode/launch.json`).

## License

MIT
