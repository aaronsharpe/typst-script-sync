const vscode = require('vscode');
const path = require('path');
const fs = require('fs');

let output;
let statusBar;
let debounceTimer = null;
let lastSentSlide = -1;       // last slide we drove the .typ cursor to
let lastSyncedMdSlide = -1;   // last slide we drove the markdown cursor to
let suppressUntil = 0;        // ignore selection events until this timestamp (ms)
const slideMapCache = new Map(); // fsPath → { version, slideLines }

function log(...parts) {
  if (!output) return;
  const ts = new Date().toISOString().slice(11, 23);
  output.appendLine(`[${ts}] ${parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ')}`);
}

function vlog(...parts) {
  if (getConfig().verbose) log(...parts);
}

function getConfig() {
  const c = vscode.workspace.getConfiguration('typstScriptSync');
  return {
    autoSync: c.get('autoSync', true),
    debounceMs: c.get('debounceMs', 150),
    headingPattern: c.get('headingPattern', '^#{1,6}\\s+(\\d+)\\.'),
    typstFile: c.get('typstFile', ''),
    verbose: c.get('verbose', false),
  };
}

function setStatus(text, tooltip) {
  if (!statusBar) return;
  statusBar.text = `$(book) ${text}`;
  statusBar.tooltip = tooltip || text;
  statusBar.show();
}

// ---- Slide map -------------------------------------------------------------

function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/**
 * Parse a Typst source for slide-producing constructs and return the line
 * (0-based) where each slide begins. Index = slide number - 1.
 *
 * Counts as a slide:
 *   - `^==\s` headings
 *   - `^#slide(` calls
 *   - References `^#NAME\b` to let-bound names whose body contains a `==` or
 *     `#slide(` (e.g. Touying-style `#let outline-slide = [== Outline ...]`).
 *
 * Lines inside `#let NAME = [ ... ]` blocks are skipped (counted only at the
 * reference site).
 */
function parseSlideMap(text) {
  const lines = text.split('\n');
  const letBlocks = []; // { name, startLine, endLine, hasSlide }

  // Pass 1: locate let-blocks of the form  #let NAME = [ ... ]
  let cur = null;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    if (!cur) {
      const m = L.match(/^#let\s+([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*\[/);
      if (m) {
        cur = { name: m[1], startLine: i, endLine: -1, hasSlide: false };
        depth = 0;
        const after = L.slice(L.indexOf('[') );
        for (const ch of after) {
          if (ch === '[') depth++;
          else if (ch === ']') depth--;
        }
        if (depth <= 0) { cur.endLine = i; letBlocks.push(cur); cur = null; depth = 0; }
      }
    } else {
      if (/^\s*==\s/.test(L) || /^\s*#slide\(/.test(L)) cur.hasSlide = true;
      for (const ch of L) {
        if (ch === '[') depth++;
        else if (ch === ']') depth--;
      }
      if (depth <= 0) { cur.endLine = i; letBlocks.push(cur); cur = null; depth = 0; }
    }
  }

  const slideLetNames = letBlocks.filter(b => b.hasSlide).map(b => b.name);
  const slideLetRe = slideLetNames.length
    ? new RegExp('^#(' + slideLetNames.map(escapeRegex).join('|') + ')\\b')
    : null;

  function inLet(line) {
    return letBlocks.some(b => line >= b.startLine && line <= b.endLine);
  }

  // Pass 2: count slide-producing lines outside any let-block
  const slideLines = [];
  for (let i = 0; i < lines.length; i++) {
    if (inLet(i)) continue;
    const L = lines[i];
    if (/^==\s/.test(L) || /^#slide\(/.test(L) || (slideLetRe && slideLetRe.test(L))) {
      slideLines.push(i);
    }
  }
  return { slideLines, slideLetNames };
}

function getSlideMap(doc) {
  const fsPath = doc.uri.fsPath;
  const cached = slideMapCache.get(fsPath);
  if (cached && cached.version === doc.version) return cached;
  const parsed = parseSlideMap(doc.getText());
  const entry = { version: doc.version, slideLines: parsed.slideLines, slideLetNames: parsed.slideLetNames };
  slideMapCache.set(fsPath, entry);
  vlog('parsed', fsPath, `(${parsed.slideLines.length} slides; let-slides: ${parsed.slideLetNames.join(',') || 'none'})`);
  return entry;
}

// ---- File discovery --------------------------------------------------------

async function resolveTypstUri(markdownDoc) {
  const cfg = getConfig();
  if (cfg.typstFile) {
    const p = path.isAbsolute(cfg.typstFile)
      ? cfg.typstFile
      : path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '', cfg.typstFile);
    if (fs.existsSync(p)) return vscode.Uri.file(p);
  }
  // Auto-detect: any .typ file in the same folder as the markdown
  const dir = path.dirname(markdownDoc.uri.fsPath);
  let entries;
  try { entries = fs.readdirSync(dir); } catch { return null; }
  const candidates = entries.filter(f => f.endsWith('.typ')).map(f => path.join(dir, f));
  if (candidates.length === 0) return null;
  // Prefer main.typ if present
  const main = candidates.find(f => path.basename(f) === 'main.typ');
  return vscode.Uri.file(main || candidates[0]);
}

async function ensureTypstEditor(uri) {
  const fsPath = uri.fsPath;
  const visible = vscode.window.visibleTextEditors.find(
    e => e.document.uri.fsPath === fsPath
  );
  if (visible) return visible;
  const doc = await vscode.workspace.openTextDocument(uri);
  return vscode.window.showTextDocument(doc, {
    viewColumn: vscode.ViewColumn.Beside,
    preserveFocus: true,
    preview: false,
  });
}

// ---- Sync ------------------------------------------------------------------

function findSlideNumber(document, line) {
  const re = new RegExp(getConfig().headingPattern);
  for (let i = line; i >= 0; i--) {
    const m = document.lineAt(i).text.match(re);
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

async function jumpToSlide(slide) {
  if (slide === lastSentSlide) { vlog('skip', { slide, reason: 'unchanged' }); return; }
  const md = vscode.window.activeTextEditor?.document;
  if (!md) return;

  try {
    await vscode.commands.executeCommand('typst-preview.revealDocument', {
      position: { page_no: slide, x: 0, y: 0 },
    });
    vlog('revealDocument', slide);
  } catch (e) {
    log('revealDocument failed', e.message || e);
  }

  const typUri = await resolveTypstUri(md);
  if (!typUri) {
    setStatus('no .typ', 'No .typ file found alongside this markdown');
    return;
  }
  const editor = await ensureTypstEditor(typUri);
  const map = getSlideMap(editor.document);
  if (slide < 1 || slide > map.slideLines.length) {
    setStatus(`slide ${slide}?`, `Slide ${slide} not found in ${path.basename(typUri.fsPath)} (only ${map.slideLines.length} slides)`);
    return;
  }
  const targetLine = map.slideLines[slide - 1];
  const pos = new vscode.Position(targetLine, 0);
  suppressUntil = Date.now() + 400;
  editor.selection = new vscode.Selection(pos, pos);
  editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
  lastSentSlide = slide;
  setStatus(`slide ${slide}`, `→ ${path.basename(typUri.fsPath)}:${targetLine + 1}`);
  vlog('md→typ', { slide, line: targetLine });
}

// Reverse direction: cursor moved in main.typ → set markdown cursor at the
// matching `## N.` heading.
function findScriptHeadingLine(doc, slide) {
  const re = new RegExp(getConfig().headingPattern);
  for (let i = 0; i < doc.lineCount; i++) {
    const m = doc.lineAt(i).text.match(re);
    if (m && parseInt(m[1], 10) === slide) return i;
  }
  return null;
}

async function findMarkdownEditor(typUri) {
  const dir = path.dirname(typUri.fsPath);
  // Prefer a visible markdown editor in the same workspace folder
  const visible = vscode.window.visibleTextEditors.find(
    e => e.document.languageId === 'markdown'
      && e.document.uri.scheme === 'file'
      && path.dirname(e.document.uri.fsPath) === dir
  );
  if (visible) return visible;
  // Fallback: pick any markdown file alongside the .typ
  let entries;
  try { entries = fs.readdirSync(dir); } catch { return null; }
  const md = entries.find(f => f.endsWith('.md'));
  if (!md) return null;
  const doc = await vscode.workspace.openTextDocument(path.join(dir, md));
  return vscode.window.showTextDocument(doc, {
    viewColumn: vscode.ViewColumn.Beside,
    preserveFocus: true,
    preview: false,
  });
}

async function syncMarkdownToTypstCursor(typEditor) {
  const map = getSlideMap(typEditor.document);
  const cursorLine = typEditor.selection.active.line;
  // Find the largest slide line ≤ cursorLine
  let slide = -1;
  for (let i = 0; i < map.slideLines.length; i++) {
    if (map.slideLines[i] <= cursorLine) slide = i + 1; else break;
  }
  if (slide < 1) return;
  if (slide === lastSyncedMdSlide) { vlog('typ→md skip', { slide, reason: 'unchanged' }); return; }

  const typUri = typEditor.document.uri;
  const mdEditor = await findMarkdownEditor(typUri);
  if (!mdEditor) return;
  const headingLine = findScriptHeadingLine(mdEditor.document, slide);
  if (headingLine == null) return;

  const pos = new vscode.Position(headingLine, 0);
  suppressUntil = Date.now() + 400;
  mdEditor.selection = new vscode.Selection(pos, pos);
  mdEditor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
  lastSyncedMdSlide = slide;
  setStatus(`slide ${slide}`, `← ${path.basename(typUri.fsPath)}:${cursorLine + 1}`);
  vlog('typ→md', { slide, mdLine: headingLine });
}

function syncFromEditor(editor, source) {
  if (!editor) return;
  if (editor.document.languageId !== 'markdown') return;
  const slide = findSlideNumber(editor.document, editor.selection.active.line);
  if (slide == null) {
    setStatus('idle', 'No `## N.` heading above cursor');
    return;
  }
  vlog('detected', { source, line: editor.selection.active.line, slide });
  jumpToSlide(slide);
}

function onVisibleRangeChanged(e) {
  if (e.textEditor.document.uri.scheme !== 'file') return;
  if (Date.now() < suppressUntil) return;
  if (!getConfig().autoSync) return;
  if (e.textEditor.document.languageId !== 'markdown') return;
  const visible = e.textEditor.visibleRanges[0];
  if (!visible) return;
  // Pick the deepest `## N.` heading whose line is visible at or above the
  // upper half of the viewport — i.e., the section whose top has scrolled
  // into view. Falls back to walking back from the top of the viewport.
  const doc = e.textEditor.document;
  const re = new RegExp(getConfig().headingPattern);
  const top = visible.start.line;
  const mid = Math.floor((visible.start.line + visible.end.line) / 2);
  let slide = null;
  for (let i = mid; i >= top; i--) {
    const m = doc.lineAt(i).text.match(re);
    if (m) { slide = parseInt(m[1], 10); break; }
  }
  if (slide == null) slide = findSlideNumber(doc, top);
  if (slide == null) return;
  if (slide === lastSentSlide) return;
  vlog('viewport', { top: visible.start.line, ref: refLine, slide });
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => jumpToSlide(slide), getConfig().debounceMs);
}

function onCursorMoved(e) {
  if (e.textEditor.document.uri.scheme !== 'file') return;
  if (Date.now() < suppressUntil) return;
  if (!getConfig().autoSync) return;
  const lang = e.textEditor.document.languageId;
  vlog('selection', { lang, file: path.basename(e.textEditor.document.uri.fsPath), line: e.textEditor.selection.active.line, kind: e.kind });
  if (debounceTimer) clearTimeout(debounceTimer);
  if (lang === 'markdown') {
    debounceTimer = setTimeout(() => syncFromEditor(e.textEditor, 'cursor'), getConfig().debounceMs);
  } else if (lang === 'typst') {
    debounceTimer = setTimeout(() => syncMarkdownToTypstCursor(e.textEditor), getConfig().debounceMs);
  }
}

// ---- Diagnostics -----------------------------------------------------------

async function showDiagnostics() {
  output.show(true);
  log('--- diagnostics ---');
  const cmds = await vscode.commands.getCommands(true);
  log('typst-preview.revealDocument:', cmds.includes('typst-preview.revealDocument'));
  log('tinymist.doInspectPreviewState:', cmds.includes('tinymist.doInspectPreviewState'));
  try {
    const state = await vscode.commands.executeCommand('tinymist.doInspectPreviewState');
    log('preview tasks:', state?.tasks?.length ?? 'unknown');
  } catch (e) { log('inspect preview failed', e.message || e); }

  const ed = vscode.window.activeTextEditor;
  log('active editor:', ed ? `${ed.document.languageId} ${ed.document.uri.fsPath}` : 'none');
  if (ed?.document.languageId === 'markdown') {
    const slide = findSlideNumber(ed.document, ed.selection.active.line);
    log('cursor → slide', slide);
    const typUri = await resolveTypstUri(ed.document);
    log('resolved .typ:', typUri ? typUri.fsPath : 'NONE');
    if (typUri) {
      const doc = await vscode.workspace.openTextDocument(typUri);
      const map = getSlideMap(doc);
      log('total slides:', map.slideLines.length);
      log('first 5 slide lines (1-based):', map.slideLines.slice(0, 5).map(l => l + 1));
      if (slide != null) {
        const tline = map.slideLines[slide - 1];
        log(`slide ${slide} → line`, tline != null ? tline + 1 : 'OUT OF RANGE');
      }
    }
  }
  const previewSync = vscode.workspace.getConfiguration('typst-preview').get('scrollSync');
  log('typst-preview.scrollSync =', previewSync);
  if (previewSync && previewSync !== 'onSelectionChange') {
    log('!! recommend setting `typst-preview.scrollSync` to `onSelectionChange` for programmatic cursor sync');
  }
  log('config:', getConfig());
  log('--- end diagnostics ---');
}

// ---- Activation ------------------------------------------------------------

function activate(context) {
  output = vscode.window.createOutputChannel('Typst Script Sync');
  log('activated');
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = 'typstScriptSync.syncNow';
  setStatus('ready');

  context.subscriptions.push(
    output,
    statusBar,
    vscode.window.onDidChangeTextEditorSelection(onCursorMoved),
    vscode.window.onDidChangeTextEditorVisibleRanges(onVisibleRangeChanged),
    vscode.workspace.onDidChangeTextDocument(e => {
      if (e.document.languageId === 'typst') slideMapCache.delete(e.document.uri.fsPath);
    }),
    vscode.commands.registerCommand('typstScriptSync.syncNow', () => {
      lastSentSlide = -1;
      syncFromEditor(vscode.window.activeTextEditor, 'manual');
    }),
    vscode.commands.registerCommand('typstScriptSync.toggle', async () => {
      const c = vscode.workspace.getConfiguration('typstScriptSync');
      const next = !c.get('autoSync', true);
      await c.update('autoSync', next, vscode.ConfigurationTarget.Workspace);
      vscode.window.showInformationMessage(`Typst Script Sync: auto-sync ${next ? 'on' : 'off'}`);
    }),
    vscode.commands.registerCommand('typstScriptSync.showDiagnostics', showDiagnostics),
  );
}

function deactivate() {
  if (debounceTimer) clearTimeout(debounceTimer);
}

module.exports = { activate, deactivate, parseSlideMap };
