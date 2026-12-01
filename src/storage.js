// Local persistence for Phase 5: named designs and saved images (renders / screenshots) in IndexedDB.
// Everything stays in this browser; export/import JSON files to move designs between computers.
const DB_NAME = 'hillside-planner', DB_VER = 1;
let dbp = null;

function db() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('designs')) d.createObjectStore('designs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('images')) d.createObjectStore('images', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    let out; const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => resolve(out); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
  });
}
export const uid = (p) => p + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ---- designs: { id, name, created, updated, doc, thumb }
export const listDesigns = async () => ((await tx('designs', 'readonly', (s) => s.getAll())) || []).sort((a, b) => b.updated - a.updated);
export const getDesign = (id) => tx('designs', 'readonly', (s) => s.get(id));
export const putDesign = (d) => tx('designs', 'readwrite', (s) => s.put(d));
export const deleteDesign = (id) => tx('designs', 'readwrite', (s) => s.delete(id));

// ---- images: { id, name, created, design, kind: 'render'|'screenshot'|'plan', blob, w, h, thumb }
export const listImages = async () => ((await tx('images', 'readonly', (s) => s.getAll())) || []).sort((a, b) => b.created - a.created);
export const getImage = (id) => tx('images', 'readonly', (s) => s.get(id));
export const putImage = (im) => tx('images', 'readwrite', (s) => s.put(im));
export const deleteImage = (id) => tx('images', 'readwrite', (s) => s.delete(id));

/** small JPEG thumbnail (data URL) from an image URL */
export async function thumbnail(url, w = 320) {
  const img = new Image(); img.src = url; await img.decode();
  const c = document.createElement('canvas'); c.width = w; c.height = Math.round((img.height / img.width) * w);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}
export const dataURLtoBlob = async (url) => (await fetch(url)).blob();
