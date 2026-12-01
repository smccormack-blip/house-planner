// Application bootstrap: load the property document, wire store ⇄ viewer ⇄ UI, keyboard shortcuts.
import { Store } from '@hp/src/store.js';
import { Viewer } from '@hp/src/viewer.js';
import { UI } from '@hp/src/ui.js';

async function loadReference() {
  if (window.__HP_EMBED?.reference) return structuredClone(window.__HP_EMBED.reference); // single-file shared copy
  const res = await fetch('../model/property.json', { cache: 'no-store' });
  if (!res.ok) throw new Error(`Could not load model/property.json (${res.status})`);
  return res.json();
}

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

async function main() {
  const reference = await loadReference();
  const refHash = hash(JSON.stringify(reference));
  const saved = Store.loadAutosave();
  const params = new URLSearchParams(location.search);
  let doc = structuredClone(reference), restored = false, staleSave = false;
  if (saved?.doc && !params.has('fresh')) {
    if (saved.refHash === refHash) { doc = saved.doc; restored = true; } else staleSave = true;
  }
  doc.objects ||= [];

  const store = new Store(doc, { autosaveMeta: { refHash } });

  const viewer = new Viewer(document.getElementById('viewport'), store);
  const ui = new UI(store, viewer, reference);
  window.app = { store, viewer, ui }; // handy for debugging / automated checks

  if (restored) ui.toast(`Restored your last session (${new Date(saved.savedAt).toLocaleString()})`, { action: { label: 'Start fresh', fn: () => store.replace(structuredClone(reference), 'Start fresh') } });
  if (staleSave) ui.toast('The reference model was updated, so your previous session was not restored.', { action: { label: 'Restore anyway', fn: () => store.replace(saved.doc, 'Restore previous session') } });

  const startMode = params.get('mode'); if (startMode) viewer.setMode(startMode);
  const startView = params.get('view'); if (startView) viewer.setView(startView);
  const startEnv = params.get('env'); if (startEnv) viewer.setEnvironment(/^\d/.test(startEnv) ? { preset: 'custom', hour: +startEnv } : { preset: startEnv });
  if (params.has('ll')) viewer.setLightLevels({ enabled: true });
  if (params.has('lm')) viewer.setLightView('surfaces');
  if (params.get('pq')) viewer.setPhotoQuality(params.get('pq'));
  if (params.has('photo')) setTimeout(() => viewer.startPhoto(), 300);
  if (params.get('scheme')) ui.applyScheme(params.get('scheme'));
  const startTab = params.get('tab'); if (startTab) { ui.tab = startTab; ui.renderPanel(); }
  document.getElementById('loading').remove();

  addEventListener('keydown', (e) => {
    const inField = e.target.closest?.('input, select, textarea');
    if (inField) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.code === 'KeyZ' && !e.shiftKey) { e.preventDefault(); store.undo(); return; }
    if (ctrl && (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey))) { e.preventDefault(); store.redo(); return; }
    if (ctrl && e.code === 'KeyD') { e.preventDefault(); ui.duplicateSelected(); return; }
    if (ctrl && e.code === 'KeyA') { e.preventDefault(); ui.selectLights('all'); return; }
    if (ctrl && e.code === 'KeyS') { e.preventDefault(); ui.quickSave(); return; }
    if (e.code === 'Tab' && viewer.mode === 'walk') { e.preventDefault(); viewer.setWalkEdit(!viewer.walkEdit); return; }
    if (viewer.selectedIds.length && viewer.mode !== 'plan') {
      const big = e.shiftKey;
      const mv = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'fwd', ArrowDown: 'back' }[e.code];
      if (mv) { e.preventDefault(); ui.nudgeView(mv, big); return; }
      if (e.code === 'PageUp' || e.code === 'BracketRight') { e.preventDefault(); ui.raiseSelected(1, big); return; }
      if (e.code === 'PageDown' || e.code === 'BracketLeft') { e.preventDefault(); ui.raiseSelected(-1, big); return; }
    }
    if (e.code === 'KeyF' && !ctrl) { if (viewer.mode === 'walk') viewer.setFly(!viewer.fly); else viewer.focusSelection(); return; }
    if (viewer.mode === 'walk' && viewer.fly && /^Key[QEC]$/.test(e.code)) return; // fly up / down
    if (viewer.mode === 'walk' && e.code === 'KeyE') { const n = viewer.interact(); ui.toast(n ? `Switched: ${n}` : 'Aim the crosshair at a light or switch, then press E'); return; }
    if (viewer.mode === 'walk' && /^(Key[WASD]|Arrow|Shift|Space)/.test(e.code)) return; // movement keys belong to walking
    switch (e.code) {
      case 'Escape': viewer.cancel(); break;
      case 'Digit1': viewer.setMode('orbit'); break;
      case 'Digit2': viewer.setMode('walk'); break;
      case 'Digit3': viewer.setMode('plan'); break;
      case 'KeyV': viewer.setTool('select'); break;
      case 'KeyM': viewer.setTool(viewer.tool === 'measure' ? 'select' : 'measure'); ui.tab = 'measure'; ui.renderPanel(); break;
      case 'KeyG': if (viewer.selection?.kind === 'object') { viewer.setTool('select'); viewer.setGizmoMode('translate'); } break;
      case 'KeyR': if (viewer.tool === 'place') viewer.rotateGhost(e.shiftKey ? -15 : 90); else if (viewer.selection?.kind === 'object') { viewer.setTool('select'); viewer.setGizmoMode('rotate'); } break;
      case 'Delete': case 'Backspace': ui.deleteSelected(); break;
      case 'ArrowLeft': if (viewer.selectedIds.length) { e.preventDefault(); ui.nudge(-1, 0); } break;
      case 'ArrowRight': if (viewer.selectedIds.length) { e.preventDefault(); ui.nudge(1, 0); } break;
      case 'ArrowUp': if (viewer.selectedIds.length) { e.preventDefault(); ui.nudge(0, 1); } break;
      case 'ArrowDown': if (viewer.selectedIds.length) { e.preventDefault(); ui.nudge(0, -1); } break;
      default: break;
    }
  });
}

main().catch((e) => {
  console.error(e);
  const l = document.getElementById('loading');
  if (l) l.textContent = 'Failed to start: ' + e.message;
});
