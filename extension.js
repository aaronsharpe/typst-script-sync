const vscode = require('vscode');

let lastSentPage = -1;
let debounceTimer = null;
let output;
let statusBar;

function log(...parts) {
  if (!output) return;
  const ts = new Date().toISOString().slice(11, 23);
  output.appendLine(`[${ts}] ${parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ')}`);
}

function getConfig() {
  const c = vscode.workspace.getConfiguration('typstScriptSync');
  return {
    autoSync: c.get('autoSync', true),
    debounceMs: c.get('debounceMs', 150),
    headingPattern: c.get('headingPattern', '^#{1,6}\\s+(\\d+)\\.'),
    pageOffset: c.get('pageOffset', 0),
  };
}

function findSlideNumber(document, line) {
  const re = new RegExp(getConfig().headingPattern);
  for (let i = line; i >= 0; i--) {
    const text = document.lineAt(i).text;
    const m = text.match(re);
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

function setStatus(text, tooltip) {
  if (!statusBar) return;
  statusBar.text = `$(book) ${text}`;
  statusBar.tooltip = tooltip || text;
  statusBar.show();
}

async function isPreviewActive() {
  try {
    const state = await vscode.commands.executeCommand('tinymist.doInspectPreviewState');
    const tasks = state && state.tasks ? state.tasks : [];
    return tasks.length > 0;
  } catch {
    return null; // command not registered → unknown
  }
}

async function jumpPreviewTo(page) {
  const target = page + getConfig().pageOffset;
  if (target === lastSentPage) {
    log('skip', { page, target, reason: 'unchanged' });
    return;
  }
  lastSentPage = target;
  setStatus(`slide ${page}`, `Last sync: slide ${page} (page ${target})`);
  log('jump', { page, target });
  try {
    await vscode.commands.executeCommand('typst-preview.revealDocument', {
      position: { page: target, x: 0, y: 0 },
    });
    log('jump ok');
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    log('jump error', msg);
    setStatus('error', `revealDocument failed: ${msg}`);
  }
}

function syncFromEditor(editor, source) {
  if (!editor) { log('skip', source, 'no editor'); return; }
  if (editor.document.languageId !== 'markdown') {
    log('skip', source, 'lang=' + editor.document.languageId);
    return;
  }
  const line = editor.selection.active.line;
  const page = findSlideNumber(editor.document, line);
  if (page == null) {
    log('skip', source, 'no slide heading above line ' + line);
    setStatus('idle', 'No `## N.` heading above cursor');
    return;
  }
  log('detected', { source, line, page });
  jumpPreviewTo(page);
}

function onCursorMoved(e) {
  if (!getConfig().autoSync) {
    log('cursor', 'auto-sync off');
    return;
  }
  if (e.textEditor.document.languageId !== 'markdown') return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => syncFromEditor(e.textEditor, 'cursor'), getConfig().debounceMs);
}

async function showDiagnostics() {
  output.show(true);
  log('--- diagnostics ---');
  const cmds = await vscode.commands.getCommands(true);
  log('typst-preview.revealDocument registered:', cmds.includes('typst-preview.revealDocument'));
  log('tinymist.doInspectPreviewState registered:', cmds.includes('tinymist.doInspectPreviewState'));
  const active = await isPreviewActive();
  log('preview tasks active:', active === null ? 'unknown (cmd missing)' : active);
  const ed = vscode.window.activeTextEditor;
  log('active editor:', ed ? `${ed.document.languageId} ${ed.document.uri.fsPath}` : 'none');
  if (ed && ed.document.languageId === 'markdown') {
    const page = findSlideNumber(ed.document, ed.selection.active.line);
    log('page detected from cursor:', page);
  }
  log('config:', getConfig());
  log('--- end diagnostics ---');
}

function activate(context) {
  output = vscode.window.createOutputChannel('Typst Script Sync');
  log('activated');
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = 'typstScriptSync.syncNow';
  setStatus('ready', 'Typst Script Sync — click to force sync');

  context.subscriptions.push(
    output,
    statusBar,
    vscode.window.onDidChangeTextEditorSelection(onCursorMoved),
    vscode.commands.registerCommand('typstScriptSync.syncNow', () => {
      lastSentPage = -1;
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

module.exports = { activate, deactivate };
