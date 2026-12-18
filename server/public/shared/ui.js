// Gemeinsame Bausteine für Dashboard und Verwaltung. Texte immer per textContent, nie als HTML.
export const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // CSSOM, von der CSP erlaubt
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(2)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};
export const num = (n, d = 1) => Number(n).toLocaleString('de-DE', { maximumFractionDigits: d });
export const when = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '–');

/** Barrierearmer Dialog (nativ <dialog>): ersetzt confirm/prompt/alert. */
function dialog({ title, text, input, ok = 'OK', cancel = 'Abbrechen', danger = false }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dlg', 'aria-labelledby': 'dlgTitle' });
    const field = input ? h('input', { type: 'text', value: input.value ?? '', maxlength: input.maxlength ?? 80, 'aria-label': input.label }) : null;
    const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.append(h('form', { method: 'dialog', onsubmit: (e) => { e.preventDefault(); done(field ? field.value.trim() : true); } },
      h('h2', { id: 'dlgTitle' }, title),
      text && h('p', { class: 'muted' }, text),
      field,
      h('div', { class: 'tools dlg-actions' },
        cancel && h('button', { type: 'button', class: 'ghost', onclick: () => done(field ? null : false) }, cancel),
        h('button', { type: 'submit', class: 'btn' + (danger ? ' danger' : '') }, ok))));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(field ? null : false); });
    document.body.append(dlg);
    dlg.showModal();
    (field || dlg.querySelector('button[type=submit]')).focus();
    field?.select();
  });
}
export const confirmDialog = (title, text, ok = 'Bestätigen', danger = true) => dialog({ title, text, ok, danger });
export const promptDialog = (title, value, label = title) => dialog({ title, input: { value, label }, ok: 'Speichern' });
export const infoDialog = (title, text) => dialog({ title, text, cancel: null });

/** Kurze Rückmeldung unten am Bildschirm. */
export function toast(text, kind = 'ok') {
  let box = document.getElementById('toasts');
  if (!box) { box = h('div', { id: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(box); }
  const t = h('div', { class: 'toast ' + kind }, text);
  box.append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3000);
}

export const skeleton = (rows = 3) => h('div', { class: 'skeleton', 'aria-busy': 'true', 'aria-label': 'Lädt …' }, Array.from({ length: rows }, () => h('div', { class: 'sk' })));

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Kopiert.'); } catch { toast('Bitte markieren und kopieren.', 'err'); }
}

export async function saveBlob(res, filename) {
  const href = URL.createObjectURL(await res.blob());
  const a = h('a', { href, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 2000);
}

/** Vollbild-Ansicht des Klassencodes für den Beamer. */
export function showCodeFullscreen(displayCode, name) {
  const dlg = h('dialog', { class: 'dlg projector', 'aria-label': 'Klassencode groß' },
    h('p', { class: 'muted' }, `${name} · auf klimaimnetz.de „Klassencode“ eingeben`),
    h('div', { class: 'code huge' }, displayCode),
    h('button', { type: 'button', class: 'btn', onclick: () => { dlg.close(); dlg.remove(); } }, 'Schließen'));
  dlg.addEventListener('cancel', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

/** Setzt bei allen Tabellenzellen den Spaltennamen als data-label (für die Kartenansicht auf dem Handy). */
let labelQueued = false;
function labelTables() {
  labelQueued = false;
  for (const table of document.querySelectorAll('table')) {
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    for (const tr of table.querySelectorAll('tbody tr')) {
      [...tr.children].forEach((td, i) => { if (td.dataset.label !== (heads[i] ?? '')) td.dataset.label = heads[i] ?? ''; });
    }
  }
}
new MutationObserver(() => { if (!labelQueued) { labelQueued = true; requestAnimationFrame(labelTables); } })
  .observe(document.body, { childList: true, subtree: true });
