// Verwaltung für die Inhaber. Anmeldung per E-Mail + Passwort (Inhaber-Konto) oder Hauptschlüssel.
import { h, num, when, confirmDialog, promptDialog, toast, skeleton, copyText, saveBlob } from '/assets/ui.js';

const app = document.getElementById('app');
const who = document.getElementById('who');
const KEY = 'klima.adminKey'; // nur Hauptschlüssel, nur in dieser Browser-Sitzung

const getKey = () => sessionStorage.getItem(KEY);
const setKey = (k) => sessionStorage.setItem(KEY, k);
const clearKey = () => sessionStorage.removeItem(KEY);

async function api(method, url, body, { raw = false } = {}) {
  const key = getKey();
  const res = await fetch(url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw && res.ok) return res;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || `Fehler ${res.status}`); e.status = res.status; e.code = data.code; throw e; }
  return data;
}

let me = null;
let tab = 'overview';
const TABS = { overview: 'Übersicht', teachers: 'Lehrkräfte', classes: 'Klassen', access: 'Inhaber', audit: 'Protokoll' };

// ---------- Anmeldung ----------
function viewLogin(note, kind = 'err') {
  who.hidden = true;
  const msg = h('p', { class: 'msg ' + kind, role: 'status' }, note || '');
  const email = h('input', { type: 'email', id: 'email', autocomplete: 'username', required: true });
  const pass = h('input', { type: 'password', id: 'pw', autocomplete: 'current-password', required: true });
  const keyIn = h('input', { type: 'password', id: 'key', autocomplete: 'off', spellcheck: 'false' });
  const fail = (err) => { msg.className = 'msg err'; msg.textContent = err.message; };

  app.replaceChildren(
    h('h1', {}, 'Verwaltung'),
    h('p', { class: 'lead' }, 'Nur für die Inhaber von klimaimnetz.de. Melde dich mit deinem Konto an. Du bist damit auch Lehrkraft und kannst eigene Klassen anlegen.'),
    h('form', { class: 'panel', style: 'max-width:520px', onsubmit: async (e) => {
      e.preventDefault();
      try {
        await api('POST', '/api/auth/login', { email: email.value, password: pass.value });
        clearKey();
        await load();
      } catch (err) { fail(err); }
    } },
      h('label', { for: 'email' }, 'E-Mail-Adresse'), email,
      h('label', { for: 'pw', style: 'margin-top:14px' }, 'Passwort'), pass,
      h('p', { style: 'margin:18px 0 0' }, h('button', { class: 'btn', type: 'submit' }, 'Anmelden')),
      h('p', { class: 'small muted' }, 'Passwort vergessen? ', h('a', { href: '/dashboard/#/forgot' }, 'Neues Passwort anfordern')),
      msg),
    h('details', { class: 'panel', style: 'max-width:520px' },
      h('summary', {}, 'Mit Hauptschlüssel anmelden'),
      h('p', { class: 'muted small' }, 'Der Hauptschlüssel (ADMIN_TOKEN auf dem Server) legt die ersten Inhaber an. Er wird nur in dieser Browser-Sitzung gemerkt.'),
      h('form', { onsubmit: async (e) => {
        e.preventDefault();
        setKey(keyIn.value.trim());
        try { await load(); } catch (err) { clearKey(); fail(err.status === 401 ? new Error('Dieser Schlüssel ist ungültig.') : err); }
      } },
        h('label', { for: 'key' }, 'Hauptschlüssel'), keyIn,
        h('p', {}, h('button', { class: 'ghost', type: 'submit' }, 'Mit Schlüssel anmelden')))),
  );
}

async function load() {
  me = await api('GET', '/api/admin/overview');
  who.hidden = false;
  document.getElementById('whoName').textContent = me.role === 'master' ? 'Hauptschlüssel' : me.name;
  document.getElementById('dashLink').hidden = me.role === 'master';
  if (me.role === 'master' && !load.done) tab = 'access';
  load.done = true;
  await show();
}

async function show() {
  try { me = { ...me, ...(await api('GET', '/api/admin/overview')) }; } catch (err) { return handle(err); }
  const ids = Object.keys(TABS).filter((id) => id !== 'access' || me.role === 'master');
  if (!ids.includes(tab)) tab = 'overview';
  const body = h('div', {}, skeleton());
  app.replaceChildren(
    h('h1', {}, 'Verwaltung'),
    h('div', { class: 'tabs', role: 'tablist' }, ids.map((id) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === id), onclick: () => { tab = id; show(); } },
        TABS[id], id === 'teachers' && me.pendingApproval ? ` (${me.pendingApproval})` : ''))),
    body,
  );
  try { await ({ overview: tabOverview, teachers: tabTeachers, classes: tabClasses, access: tabAccess, audit: tabAudit }[tab])(body); }
  catch (err) { handle(err, body); }
}

function handle(err, body) {
  if (err.status === 401) { clearKey(); return viewLogin('Bitte melde dich erneut an.'); }
  if (err.status === 403 || err.status === 503) return viewLogin(err.message);
  if (body) body.replaceChildren(h('p', { class: 'panel empty' }, err.message));
  else toast(err.message, 'err');
}

/** Führt eine Änderung aus, fragt vorher optional nach und zeigt das Ergebnis als Hinweis. */
async function act(fn, { ask, ok = 'Gespeichert.', danger = true, label = 'Bestätigen' } = {}) {
  if (ask && !(await confirmDialog(ask[0], ask[1], label, danger))) return;
  try { const r = await fn(); toast(ok); await show(); return r; } catch (err) { toast(err.message, 'err'); }
}

const download = async (url, filename) => {
  try { await saveBlob(await api('GET', url, null, { raw: true }), filename); } catch (err) { toast(err.message, 'err'); }
};

const field = (id, label, attrs = {}) => {
  const input = h('input', { id, ...attrs });
  return { input, node: h('div', { class: 'grow' }, h('label', { for: id }, label), input) };
};
const filterBox = (onInput, label = 'Suchen …') => h('input', { type: 'search', class: 'search', placeholder: label, 'aria-label': label, oninput: (e) => onInput(e.target.value.trim().toLowerCase()) });

// ---------- Übersicht ----------
async function tabOverview(body) {
  const o = await api('GET', '/api/admin/overview');
  const tile = (v, l) => h('div', { class: 'panel stat' }, h('strong', {}, v), h('span', {}, l));
  body.replaceChildren(
    h('div', { class: 'grid cols3' },
      o.pendingApproval ? h('a', { class: 'panel stat attn', href: '#', onclick: (e) => { e.preventDefault(); tab = 'teachers'; show(); } },
        h('strong', {}, o.pendingApproval), h('span', {}, o.pendingApproval === 1 ? 'Lehrkraft wartet auf Freischaltung →' : 'Lehrkräfte warten auf Freischaltung →')) : null,
      tile(o.teachers, 'Lehrkräfte'),
      tile(`${o.classes} (${o.openClasses} offen)`, 'Klassen'),
      tile(o.responses, 'Antworten insgesamt'),
      tile(o.responsesLast7Days, 'Antworten in den letzten 7 Tagen'),
      tile(o.avgCo2G == null ? '–' : `${num(o.avgCo2G, 0)} g`, 'Ø CO₂ pro Tag (Beispielwert)'),
    ),
    h('p', { class: 'muted small', style: 'margin-top:20px' }, 'Antworten enthalten keine Namen. Hier siehst du nur Summen. Einzelne Klassen findest du unter „Klassen“.'),
  );
}

// ---------- Lehrkräfte ----------
const STATUS = {
  pending_email: ['E-Mail offen', 'closed'],
  pending_approval: ['Wartet auf Freischaltung', 'wait'],
  approved: ['Freigeschaltet', ''],
  blocked: ['Gesperrt', 'closed'],
  legacy: ['Altes Schlüssel-Konto', 'closed'],
};

async function tabTeachers(body) {
  const { teachers } = await api('GET', '/api/admin/teachers');
  const order = { pending_approval: 0, pending_email: 1, approved: 2, blocked: 3, legacy: 4 };
  teachers.sort((x, y) => order[x.status] - order[y.status] || y.id - x.id);
  const setStatus = (t, status, ask, label) => act(() => api('POST', `/api/admin/teachers/${t.id}/status`, { status }), { ask, label, ok: status === 'approved' ? 'Freigeschaltet. Die Lehrkraft wird per E-Mail informiert.' : 'Gespeichert.', danger: status === 'blocked' });

  const actions = (t) => {
    if (t.role === 'owner') return [h('span', { class: 'muted small' }, 'Inhaber')];
    const del = h('button', { class: 'ghost danger small', type: 'button', onclick: () => act(() => api('DELETE', `/api/admin/teachers/${t.id}`), { ask: [`Konto „${t.name}“ löschen?`, `Das Konto, ${t.classes} Klassen und ${t.responses} Antworten werden endgültig gelöscht.`], label: 'Endgültig löschen', ok: 'Gelöscht.' }) }, 'Löschen');
    const approve = h('button', { class: 'btn small', type: 'button', onclick: () => setStatus(t, 'approved', t.status === 'pending_email' ? [`„${t.name}“ trotzdem freischalten?`, 'Die E-Mail-Adresse ist noch nicht bestätigt.'] : null, 'Freischalten') }, 'Freischalten');
    const block = h('button', { class: 'ghost small', type: 'button', onclick: () => setStatus(t, 'blocked', [`„${t.name}“ sperren?`, 'Die Anmeldung endet sofort.'], 'Sperren') }, 'Sperren');
    const unblock = h('button', { class: 'ghost small', type: 'button', onclick: () => setStatus(t, 'approved') }, 'Entsperren');
    if (t.status === 'pending_approval' || t.status === 'pending_email') return [approve, ' ', block, ' ', del];
    if (t.status === 'approved') return [block, ' ', del];
    if (t.status === 'blocked') return [unblock, ' ', del];
    return [del];
  };

  const tbody = h('tbody');
  const draw = (needle = '') => tbody.replaceChildren(...teachers
    .filter((t) => !needle || `${t.name} ${t.email ?? ''}`.toLowerCase().includes(needle))
    .map((t) => h('tr', {},
      h('td', { class: 'l' }, t.name || h('span', { class: 'muted' }, '(ohne Namen)'), t.role === 'owner' && [' ', h('span', { class: 'chip' }, 'Inhaber')]),
      h('td', { class: 'l' }, t.email || h('span', { class: 'muted' }, '–')),
      h('td', { class: 'l' }, h('span', { class: 'pill ' + STATUS[t.status]?.[1] }, STATUS[t.status]?.[0] ?? t.status)),
      h('td', {}, t.newsletter && t.verifiedAt ? 'Ja' : '–'),
      h('td', {}, t.classes), h('td', {}, t.responses),
      h('td', { style: 'white-space:nowrap' }, actions(t)))));
  draw();

  body.replaceChildren(
    h('div', { class: 'tools', style: 'margin-bottom:14px' },
      filterBox(draw, 'Name oder E-Mail suchen'),
      h('span', { class: 'sp' }),
      h('button', { class: 'ghost small', type: 'button', onclick: () => download('/api/admin/newsletter.csv', 'newsletter.csv') }, 'Newsletter-Liste (CSV)')),
    teachers.length
      ? h('div', { class: 'panel scroll' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Name', 'E-Mail', 'Status', 'Newsletter', 'Klassen', 'Antworten', ''].map((t, i) => h('th', { class: i < 3 ? 'l' : '' }, t)))), tbody))
      : h('p', { class: 'panel empty' }, 'Noch keine Lehrkräfte. Sie registrieren sich selbst unter /dashboard/ und erscheinen hier zur Freischaltung.'));
}

// ---------- Klassen ----------
async function tabClasses(body) {
  const [{ classes }, { teachers }] = await Promise.all([api('GET', '/api/admin/classes'), api('GET', '/api/admin/teachers-approved')]);
  const name = field('cname', 'Name der neuen Klasse', { type: 'text', maxlength: '60', placeholder: 'z. B. 8b Biologie', autocomplete: 'off', required: true });
  const sel = h('select', { id: 'cteacher' },
    me.role === 'owner' ? h('option', { value: '' }, 'Ich selbst (Inhaber)') : h('option', { value: '' }, 'Lehrkraft wählen …'),
    teachers.filter((t) => t.id !== me.teacherId).map((t) => h('option', { value: t.id }, `${t.name}${t.role === 'owner' ? ' (Inhaber)' : ''}`)));
  const tbody = h('tbody');
  const draw = (needle = '') => tbody.replaceChildren(...classes
    .filter((c) => !needle || `${c.name} ${c.teacher ?? ''} ${c.code}`.toLowerCase().includes(needle))
    .map((c) => h('tr', {},
      h('td', { class: 'l' }, c.name), h('td', { class: 'l' }, h('span', { class: 'code' }, c.displayCode)), h('td', { class: 'l' }, c.teacher || '–'),
      h('td', { class: 'l' }, h('span', { class: 'pill' + (c.open ? '' : ' closed') }, c.open ? 'Offen' : 'Geschlossen')),
      h('td', {}, c.responseCount), h('td', {}, c.avgCo2G == null ? '–' : `${num(c.avgCo2G, 0)} g`),
      h('td', { style: 'white-space:nowrap' },
        me.role === 'owner' && [h('a', { class: 'ghost small btnlink', href: `/dashboard/#/class/${c.code}` }, 'Auswertung'), ' '],
        h('button', { class: 'ghost small', type: 'button', onclick: async () => { const n = await promptDialog('Klasse umbenennen', c.name, 'Neuer Name'); if (n && n !== c.name) act(() => api('PATCH', `/api/admin/classes/${c.code}`, { name: n })); } }, 'Umbenennen'), ' ',
        h('button', { class: 'ghost small', type: 'button', onclick: () => act(() => api('PATCH', `/api/admin/classes/${c.code}`, { open: !c.open })) }, c.open ? 'Schließen' : 'Öffnen'), ' ',
        h('button', { class: 'ghost small', type: 'button', disabled: !c.responseCount, onclick: () => download(`/api/admin/classes/${c.code}/export.csv`, `klasse-${c.code}.csv`) }, 'CSV'), ' ',
        h('button', { class: 'ghost danger small', type: 'button', onclick: () => act(() => api('DELETE', `/api/admin/classes/${c.code}`), { ask: [`Klasse „${c.name}“ löschen?`, `${c.responseCount} Antworten werden endgültig gelöscht.`], label: 'Endgültig löschen', ok: 'Gelöscht.' }) }, 'Löschen')))));
  draw();

  body.replaceChildren(
    h('form', { class: 'panel', onsubmit: async (e) => {
      e.preventDefault();
      const payload = { name: name.input.value };
      if (sel.value) payload.teacherId = Number(sel.value);
      const r = await act(() => api('POST', '/api/admin/classes', payload), { ok: 'Klasse angelegt.' });
      if (r) toast(`Klassencode: ${r.displayCode}`);
    } },
      h('h3', {}, 'Neue Klasse anlegen'),
      h('div', { class: 'row', style: 'margin-top:12px' }, name.node,
        h('div', { class: 'grow' }, h('label', { for: 'cteacher' }, 'Für wen?'), sel),
        h('button', { class: 'btn', type: 'submit' }, 'Anlegen'))),
    h('div', { class: 'tools', style: 'margin:20px 0 14px' }, filterBox(draw, 'Klasse, Lehrkraft oder Code suchen')),
    classes.length
      ? h('div', { class: 'panel scroll' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Klasse', 'Code', 'Lehrkraft', 'Status', 'Antworten', 'Ø CO₂', ''].map((t, i) => h('th', { class: i < 4 ? 'l' : '' }, t)))), tbody))
      : h('p', { class: 'panel empty' }, 'Noch keine Klassen.'));
}

// ---------- Inhaber ----------
async function tabAccess(body) {
  const { max, owners } = await api('GET', '/api/admin/access');
  const name = field('oname', 'Name', { type: 'text', maxlength: '60', autocomplete: 'off', required: true });
  const mail = field('omail', 'E-Mail-Adresse', { type: 'email', maxlength: '120', autocomplete: 'off', required: true });
  const slots = [
    ...owners.map((o) => h('div', { class: 'slot' },
      h('span', { class: 'nm' }, o.name, o.email && h('span', { class: 'muted small' }, ` · ${o.email}`)),
      h('span', { class: 'muted small' }, `angelegt ${when(o.createdAt)}`),
      h('button', { class: 'ghost danger small', type: 'button', onclick: () => act(() => api('DELETE', `/api/admin/access/${o.id}`), { ask: [`Inhaber-Rolle von „${o.name}“ entfernen?`, 'Das Konto bleibt als normale Lehrkraft erhalten.'], label: 'Entfernen', ok: 'Entfernt.' }) }, 'Entfernen'))),
    ...Array.from({ length: max - owners.length }, (_, i) => h('div', { class: 'slot free' }, `Platz ${owners.length + i + 1} ist frei`)),
  ];
  body.replaceChildren(...[
    h('div', { class: 'panel' },
      h('h2', {}, `Inhaber (${owners.length} von ${max})`),
      h('p', { class: 'muted' }, 'Inhaber melden sich mit E-Mail und Passwort an, sehen die komplette Verwaltung und sind zugleich Lehrkraft mit eigenen Klassen.'),
      slots),
    owners.length < max && h('form', { class: 'panel', onsubmit: async (e) => {
      e.preventDefault();
      try {
        const r = await api('POST', '/api/admin/access', { name: name.input.value, email: mail.input.value });
        if (r.promoted) { toast('Die Lehrkraft ist jetzt Inhaber. Sie wurde per E-Mail informiert.'); return show(); }
        showInvite(mail.input.value, r.setupLink);
      } catch (err) { toast(err.message, 'err'); }
    } },
      h('h3', {}, 'Inhaber einladen'),
      h('p', { class: 'muted small' }, 'Gibt es schon ein Lehrkräfte-Konto mit dieser E-Mail-Adresse, wird es direkt zum Inhaber. Sonst bekommt die Person einen Link, um ein Passwort festzulegen.'),
      h('div', { class: 'row', style: 'margin-top:12px' }, name.node, mail.node, h('button', { class: 'btn', type: 'submit' }, 'Einladen'))),
  ].filter(Boolean));
}

function showInvite(email, link) {
  app.replaceChildren(
    h('h1', {}, 'Einladung erstellt'),
    h('div', { class: 'panel' },
      h('p', {}, `Wir haben eine E-Mail an ${email} geschickt. Falls sie nicht ankommt, kannst du diesen Link direkt weitergeben. Er gilt 72 Stunden und kann einmal benutzt werden.`),
      h('div', { class: 'keybox' }, link),
      h('div', { class: 'tools' },
        h('button', { class: 'btn small', type: 'button', onclick: () => copyText(link) }, 'Kopieren'),
        h('span', { class: 'sp' }),
        h('button', { class: 'btn', type: 'button', onclick: show }, 'Fertig'))));
}

// ---------- Protokoll ----------
async function tabAudit(body) {
  const { entries } = await api('GET', '/api/admin/audit');
  body.replaceChildren(entries.length
    ? h('div', { class: 'panel scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Zeit', 'Wer', 'Aktion', 'Betrifft'].map((t) => h('th', { class: 'l' }, t)))),
        h('tbody', {}, entries.map((e) => h('tr', {}, h('td', { class: 'l' }, when(e.at)), h('td', { class: 'l' }, e.actor), h('td', { class: 'l' }, e.action), h('td', { class: 'l' }, e.target))))))
    : h('p', { class: 'panel empty' }, 'Noch keine Einträge.'));
}

document.getElementById('logout').addEventListener('click', async () => {
  if (!getKey()) { try { await api('POST', '/api/auth/logout', {}); } catch {} }
  clearKey(); me = null; tab = 'overview'; viewLogin('Du bist abgemeldet.', 'ok');
});

(async () => {
  try { await load(); } catch (err) { clearKey(); viewLogin(err.status === 401 ? '' : err.message); }
})();
