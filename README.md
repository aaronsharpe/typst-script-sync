# typst-script-sync

A tiny VSCode extension that scrolls a Typst slide preview as you move the
cursor through a markdown speaker-script. Convention: any markdown heading
formatted `## N. ...` is treated as "this section is the script for slide N",
and the Typst preview is jumped to PDF page `N` (1-based).

## Requirements

- Tinymist VSCode extension installed (provides the `typst-preview.revealDocument` command).
- The Typst preview is open and pinned to your slide `.typ` file (e.g. `main.typ`).
- Your slide deck uses `handout: true` (or otherwise renders one PDF page per slide), so that slide-number == page-number.

## Usage

1. Open a folder containing `main.typ` and `script.md`.
2. Start the Typst preview on `main.typ` (`Tinymist: Preview the current document`).
3. Open `script.md` side-by-side. Move the cursor — preview follows.

Number your script headings to match slide order:

```markdown
## 2. Bottom line
- ...
## 4. Bandstructure engineering with moirés
- ...
```

Skipped numbers (1, 3, 6, ...) are fine — they correspond to slides you don't
script (title slide, outline slides, divider slides).

## Settings

- `typstScriptSync.autoSync` (default `true`) — scroll on every cursor move.
- `typstScriptSync.debounceMs` (default `150`) — debounce window.
- `typstScriptSync.headingPattern` (default `^#{1,6}\s+(\d+)\.`) — regex; capture group 1 is the slide number.

## Commands

- **Typst Script Sync: Sync preview to current heading** — manual one-shot.
- **Typst Script Sync: Toggle auto-sync on cursor move** — flip `autoSync`.

## Status

MVP: markdown → preview only. Reverse direction (Typst cursor → markdown) is
already covered natively by Tinymist for source→preview; preview→markdown or
Typst→markdown is not yet implemented.
