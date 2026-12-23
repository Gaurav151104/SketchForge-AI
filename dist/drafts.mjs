// The project index stores only list metadata. Opening the library never loads all canvases.
const thumbs = new WeakMap();
function summary({ id, name, saved, image, revision }) {
  if (!thumbs.has(image)) {
    const source = document.createElement('canvas');
    source.width = image.width;
    source.height = image.height;
    source.getContext('2d').putImageData(image, 0, 0);
    const mini = document.createElement('canvas');
    mini.width = 156;
    mini.height = 104;
    const context = mini.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, mini.width, mini.height);
    thumbs.set(image, mini.toDataURL('image/webp', 0.8));
    source.width = 0;
  }
  return { id, name, saved, revision, thumbnail: thumbs.get(image) };
}

let connection;
function database() {
  return (connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('sketchforge', 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      const library = db.createObjectStore('library');
      if (!db.objectStoreNames.contains('drafts')) {
        db.createObjectStore('drafts');
        return;
      }
      // Migrate the old five-draft cache in the same upgrade transaction.
      const cursor = request.transaction.objectStore('drafts').openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row) return;
        if (row.value.id) library.put(summary(row.value), row.key);
        else if (row.key === 'index') row.delete();
        row.continue();
      };
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error('Close older studio tabs, then retry.'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      resolve(db);
    };
  }).catch((error) => {
    connection = undefined;
    throw error;
  }));
}

async function read(store, operation) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = operation(db.transaction(store).objectStore(store));
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export function loadDraft(id) {
  return read('drafts', (store) => store.get(id));
}

export async function projects() {
  const rows = await read('library', (store) => store.getAll());
  return rows.sort((a, b) => b.saved - a.saved);
}

// Compare revisions inside the write transaction. A stale tab cannot silently resurrect a deletion.
async function change(id, expected, doc) {
  const db = await database();
  const metadata = doc && summary(doc);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['library', 'drafts'], 'readwrite');
    const library = tx.objectStore('library');
    const drafts = tx.objectStore('drafts');
    const check = library.get(id);
    let failure;
    check.onsuccess = () => {
      const actual = check.result ? (check.result.revision ?? 'legacy') : null;
      if (actual !== expected) {
        failure = Error('Project changed in another tab. Back up your edits and reopen the project.');
        tx.abort();
        return;
      }
      try {
        if (doc) {
          drafts.put(doc, id);
          library.put(metadata, id);
        } else {
          drafts.delete(id);
          library.delete(id);
        }
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(doc);
    tx.onerror = (event) => {
      failure ??= event.target.error;
    };
    tx.onabort = () => reject(failure ?? tx.error ?? Error('Storage transaction cancelled.'));
  });
}

export function removeProject(row) {
  return change(row.id, row.revision ?? 'legacy', null);
}

export function saveDraft(doc, expected) {
  return change(doc.id, expected, { ...doc, revision: crypto.randomUUID() });
}

export function storageMessage(error) {
  if (error?.name === 'QuotaExceededError')
    return 'Browser storage is full. Back up your work and free space before retrying.';
  if (error?.name === 'Error') return error.message;
  return 'Browser storage is unavailable. Back up your work before leaving.';
}

// Bound queued image memory to one in-flight write and the latest pending state.
export class Autosave {
  constructor(revision, notify, write = saveDraft) {
    this.revision = revision;
    this.notify = notify;
    this.write = write;
    this.idle = Promise.resolve();
  }
  submit(entry) {
    this.next = entry;
    if (!this.writing) this.idle = this.drain();
  }
  async drain() {
    this.writing = true;
    this.notify('Saving…');
    while (this.next) {
      const snapshot = this.next;
      this.next = null;
      try {
        const saved = await this.write(snapshot, this.revision);
        this.revision = saved.revision;
        this.error = null;
      } catch (error) {
        this.error = error;
      }
    }
    this.writing = false;
    this.notify(this.error ? 'Unsaved · Open Projects' : 'Saved on this device', this.error);
  }
}
