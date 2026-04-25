const vscode = require('vscode');

let lastSentPage = -1;
let debounceTimer = null;

function getConfig() {
  const c = vscode.workspace.getConfiguration('typstScriptSync');
  return {
    autoSync: c.get('autoSync', true),
    debounceMs: c.get('debounceMs', 150),
    headingPattern: c.get('headingPattern', '^#{1,6}\\s+(\\d+)\\.'),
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

async function jumpPreviewTo(page) {
  if (page === lastSentPage) return;
  lastSentPage = page;
  try {
    await vscode.commands.executeCommand('typst-preview.revealDocument', {
      position: { page, x: 0, y: 0 },
    });
  } catch (err) {
    vscode.window.showErrorMessage(
      `typst-script-sync: failed to scroll preview (${err.message || err}). Is the Typst preview open?`
    );
  }
}

function syncFromEditor(editor) {
  if (!editor) return;
  if (editor.document.languageId !== 'markdown') return;
  const line = editor.selection.active.line;
  const page = findSlideNumber(editor.document, line);
  if (page == null) return;
  jumpPreviewTo(page);
}

function onCursorMoved(e) {
  if (!getConfig().autoSync) return;
  if (e.textEditor.document.languageId !== 'markdown') return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => syncFromEditor(e.textEditor), getConfig().debounceMs);
}

function activate(context) {
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection(onCursorMoved),
    vscode.commands.registerCommand('typstScriptSync.syncNow', () => {
      lastSentPage = -1;
      syncFromEditor(vscode.window.activeTextEditor);
    }),
    vscode.commands.registerCommand('typstScriptSync.toggle', async () => {
      const c = vscode.workspace.getConfiguration('typstScriptSync');
      const next = !c.get('autoSync', true);
      await c.update('autoSync', next, vscode.ConfigurationTarget.Workspace);
      vscode.window.showInformationMessage(`Typst Script Sync: auto-sync ${next ? 'on' : 'off'}`);
    }),
  );
}

function deactivate() {
  if (debounceTimer) clearTimeout(debounceTimer);
}

module.exports = { activate, deactivate };
