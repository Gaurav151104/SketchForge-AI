// Keep a small set of documents on the current device, including named versions but excluding transient undo stacks.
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
    request.onsuccess = () => resolve(request.result.filter((d) => d.id).sort((a, b) => b.saved - a.saved));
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

export async function showRecent(open) {
  const list = document.querySelector('#list');
  const dialog = document.querySelector('#drafts');
  list.replaceChildren();
  const recent = await loadDrafts().catch(() => null);
  if (!recent) list.textContent = 'Device storage unavailable. Export your work before leaving.';
  else if (!recent.length) list.textContent = 'Your first drawing will appear here.';
  else
    for (const item of recent) {
      const button = document.createElement('button');
      const thumb = document.createElement('canvas');
      thumb.width = item.image.width;
      thumb.height = item.image.height;
      thumb.getContext('2d').putImageData(item.image, 0, 0);
      const title = document.createElement('strong'),
        date = document.createElement('small');
      title.textContent = item.name;
      date.textContent = new Date(item.saved).toLocaleString();
      button.append(thumb, title, date);
      button.onclick = () => {
        dialog.close();
        open(item);
      };
      list.append(button);
    }
  dialog.showModal();
}
