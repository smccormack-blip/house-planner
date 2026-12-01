// Document store: holds the editable property document, snapshot-based undo/redo, change events, autosave.
import { resolveModel } from '@hp/src/model.js';

const AUTOSAVE_KEY = 'home-render:autosave:v1';

export class Store {
  constructor(doc, { autosaveMeta = {} } = {}) {
    this.doc = doc;
    this.autosaveMeta = autosaveMeta;
    this.undoStack = [];
    this.redoStack = [];
    this.listeners = new Set();
    this.resolved = resolveModel(doc);
    this._archKey = archKey(doc);
    this._saveTimer = null;
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  _emit(evt) {
    const key = archKey(this.doc);
    evt.archChanged = key !== this._archKey;
    this._archKey = key;
    if (evt.archChanged) this.resolved = resolveModel(this.doc);
    for (const fn of this.listeners) fn(evt);
    this._scheduleSave();
  }

  /** Apply a mutation as one undoable step. Returns null on success or an Error (doc unchanged). */
  commit(label, mutate) {
    const before = JSON.stringify(this.doc);
    const draft = JSON.parse(before);
    try {
      mutate(draft);
      resolveModel(draft); // validate: throws on bad expressions / references
    } catch (e) {
      return e;
    }
    if (JSON.stringify(draft) === before) return null;
    this.undoStack.push({ label, json: before });
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack = [];
    this.doc = draft;
    this._emit({ type: 'commit', label });
    return null;
  }

  replace(doc, label = 'Load') {
    this.undoStack.push({ label, json: JSON.stringify(this.doc) });
    this.redoStack = [];
    this.doc = doc;
    this._emit({ type: 'commit', label });
  }

  undo() {
    const e = this.undoStack.pop();
    if (!e) return;
    this.redoStack.push({ label: e.label, json: JSON.stringify(this.doc) });
    this.doc = JSON.parse(e.json);
    this._emit({ type: 'undo', label: e.label });
  }

  redo() {
    const e = this.redoStack.pop();
    if (!e) return;
    this.undoStack.push({ label: e.label, json: JSON.stringify(this.doc) });
    this.doc = JSON.parse(e.json);
    this._emit({ type: 'redo', label: e.label });
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  get undoLabel() { return this.undoStack.at(-1)?.label; }
  get redoLabel() { return this.redoStack.at(-1)?.label; }

  _scheduleSave() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ savedAt: new Date().toISOString(), ...this.autosaveMeta, doc: this.doc })); } catch { /* quota / private mode */ }
    }, 400);
  }

  static loadAutosave() {
    try { const s = localStorage.getItem(AUTOSAVE_KEY); return s ? JSON.parse(s) : null; } catch { return null; }
  }
  static clearAutosave() { try { localStorage.removeItem(AUTOSAVE_KEY); } catch { /* ignore */ } }
}

function archKey(doc) {
  const { objects, lighting, location, ...rest } = doc; // these never change the architecture
  return JSON.stringify(rest);
}
