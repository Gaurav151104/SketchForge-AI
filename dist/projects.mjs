import { projects, loadDraft, removeProject, saveDraft, storageMessage } from './drafts.mjs';
import { backup, restore } from './backup.mjs';
import { download } from './exchange.mjs';
import { hydrate } from './versions.mjs';

const $ = (selector) => document.querySelector(selector);
const key = 'sketchforge.active';
export function remember(id) {
  try {
    sessionStorage.setItem(key, id);
  } catch {
    /* Storage may be disabled. */
  }
}

export async function lastProject() {
  let id;
  try {
    id = sessionStorage.getItem(key);
  } catch {
    /* Fall back to last edit. */
  }
  const active = id && (await loadDraft(id));
  if (active) return active;
  const [latest] = await projects();
  return latest && loadDraft(latest.id);
}

export function matching(rows, query) {
  const normalized = query.trim().toLowerCase();
  return rows.filter((row) => row.name.toLowerCase().includes(normalized));
}

export function copyOf(doc, suffix) {
  return {
    ...doc,
    id: crypto.randomUUID(),
    revision: undefined,
    saved: Date.now(),
    name: doc.name.slice(0, 42 - suffix.length).trimEnd() + suffix,
  };
}

async function usage() {
  const el = $('#usage');
  el.textContent = 'Storage estimate unavailable';
  try {
    const { usage, quota } = await navigator.storage.estimate();
    if (!quota || !Number.isFinite(usage)) return;
    const mib = (value) => (value / 1024 ** 2).toLocaleString(undefined, { maximumFractionDigits: 1 });
    el.textContent = 'Site storage · ' + mib(usage) + ' of ' + mib(quota) + ' MiB used (estimated)';
  } catch {
    /* Estimate is optional. Saving and export work without it. */
  }
}

export function projectLibrary({ current, writer, open, fresh, renamed, retry, nameDialog }) {
  const dialog = $('#drafts'),
    list = $('#list'),
    search = $('#search-projects');
  function status(text, tone = 'success') {
    const note = $('#project-status');
    note.dataset.tone = tone;
    note.textContent = text;
  }
  let rows = [],
    working = false;

  async function task(action) {
    if (working) return;
    working = true;
    $('#project-controls').inert = true;
    status('Working…', 'pending');
    try {
      await action();
    } catch (error) {
      status(storageMessage(error), 'error');
    } finally {
      if ($('#project-status').dataset.tone === 'pending') status('');
      $('#project-controls').inert = false;
      working = false;
    }
  }
  dialog.oncancel = (event) => {
    if (working) event.preventDefault();
  };
  dialog.querySelector('form').onsubmit = (event) => {
    if (working) event.preventDefault();
  };

  function filter() {
    list.replaceChildren();
    const visible = matching(rows, search.value);
    if (!visible.length) {
      const empty = document.createElement('p');
      empty.textContent = rows.length
        ? 'No matching projects. Try a shorter name or clear the search.'
        : 'No saved projects yet. Draw a line to start a project or restore a backup.';
      list.append(empty);
    }
    for (const row of visible) {
      const item = document.createElement('article');
      const link = document.createElement('button');
      link.className = 'project-open';
      const thumb = document.createElement('img');
      thumb.src = row.thumbnail;
      thumb.alt = '';
      const title = document.createElement('strong');
      title.textContent = row.name;
      const date = document.createElement('small');
      const active = row.id === current().id;
      date.textContent = (active ? 'Open · ' : '') + 'Edited ' + new Date(row.saved).toLocaleString();
      link.append(thumb, title, date);
      link.onclick = () =>
        task(async () => {
          if (!active || writer().revision !== (row.revision ?? 'legacy')) {
            if (
              writer().error &&
              !confirm('Discard unsaved changes and open the saved copy? Cancel to back up first.')
            )
              return;
            const doc = await get(row);
            open(doc);
          }
          dialog.close();
        });
      item.append(link);
      const controls = document.createElement('div');
      controls.setAttribute('role', 'group');
      controls.setAttribute('aria-label', 'Actions for ' + row.name);
      const action = (label, handler) => {
        const b = document.createElement('button');
        b.textContent = label;
        b.onclick = handler;
        controls.append(b);
      };
      action('Rename', () =>
        nameDialog('Rename project', row.name, (name) =>
          task(async () => {
            if (active && writer().error) throw Error('Retry saving before renaming this project.');
            if (active && writer().revision !== (row.revision ?? 'legacy'))
              throw Error('Open the latest saved version before renaming.');
            const doc = await get(row);
            const saved = await saveDraft({ ...doc, name, saved: Date.now() }, row.revision ?? 'legacy');
            if (active) renamed(saved);
            search.value = '';
            await refresh();
          }),
        ),
      );
      action('Duplicate', () =>
        task(async () => {
          const copy = copyOf(await get(row), ' copy');
          await saveDraft(copy, null);
          search.value = '';
          await refresh();
          status('Created ' + copy.name + '.');
        }),
      );
      action('Delete', () => {
        if (
          !confirm('Delete “' + row.name + '” and all its saved versions and masks? This cannot be undone.')
        )
          return;
        task(async () => {
          await removeProject(row);
          if (active) fresh();
          await refresh();
          status('Project deleted.');
        });
      });
      item.append(controls);
      list.append(item);
    }
  }

  async function get(row) {
    const doc = await loadDraft(row.id);
    if (!doc || doc.revision !== row.revision)
      throw Error('The project changed. Reopen Projects to refresh.');
    return doc;
  }
  async function refresh() {
    await writer().idle;
    const doc = current();
    $('#backup').disabled = !doc.id;
    $('#retry').hidden = !writer().error;
    $('#current-project').textContent = doc.name;
    if (writer().error) status(storageMessage(writer().error), 'error');
    void usage();
    rows = await projects();
    filter();
  }
  search.oninput = filter;
  $('#recent').onclick = () => {
    search.value = '';
    list.replaceChildren();
    rows = [];
    dialog.showModal();
    task(refresh);
  };
  $('#retry').onclick = () =>
    task(async () => {
      retry();
      await refresh();
      if (!writer().error) status('Saved on this device.');
    });
  $('#backup').onclick = () =>
    task(async () => {
      const doc = current();
      const file = await backup(doc);
      download(file, (doc.name.replace(/[^a-z0-9_-]+/gi, '-') || 'design') + '.sketchforge');
      status('Backup prepared. It includes the original upload when available.');
    });
  $('#restore').onclick = () => $('#project-file').click();
  $('#project-file').onchange = (event) => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    task(async () => {
      if (writer().error) throw Error('Retry saving before switching projects.');
      const { width, height } = current().image;
      status('Validating backup…', 'pending');
      const restored = await restore(file, width, height);
      const saved = await saveDraft(copyOf(hydrate(restored), ' restored'), null);
      open(saved);
      dialog.close();
    });
  };
}
