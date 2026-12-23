// Keep a small set of documents on the current device, never their full histories.
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('sketchforge', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('drafts');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => resolve(request.result);
});
const limit = 5;
export async function loadDrafts() {
  const db = await database;
  return new Promise((resolve, reject) => {
    const request = db.transaction('drafts').objectStore('drafts').getAll();
    request.onsuccess = () =>
      resolve(request.result.filter((d) => d.id).sort((a, b) => b.saved - a.saved));
    request.onerror = () => reject(request.error);
  });
}
export async function saveDraft(doc) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('drafts', 'readwrite');
    const store = tx.objectStore('drafts');
    const index = store.get('index');
    index.onsuccess = () => {
      const ids = (index.result || []).filter((key) => key !== doc.id);
      ids.unshift(doc.id);
      while (ids.length > limit) store.delete(ids.pop());
      store.put(doc, doc.id);
      store.put(ids, 'index');
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
