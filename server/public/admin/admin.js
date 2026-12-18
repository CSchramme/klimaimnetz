// Verwaltung für die Inhaber. Alle Texte per textContent, nie als HTML.
const app = document.getElementById('app');
const who = document.getElementById('who');
const KEY = 'klima.adminKey';

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};
const num = (n, d = 1) => Number(n).toLocaleString('de-DE', { maximumFractionDigits: d });
const date = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '–');

const getKey = () => localStorage.getItem(KEY) || sessionStorage.getItem(KEY);
const setKey = (k, remember) => { clearKey(); (remember ? localStorage : sessionStorage).setItem(KEY, k); };
const clearKey = () => { localStorage.removeItem(KEY); sessionStorage.removeItem(KEY); };

async function api(method, url, body, { raw = false } = {}) {
  const key = getKey();
  const res = await fetch(url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw && res.ok) return res;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || `Fehler ${res.status}`); e.status = res.status; throw e; }
  return data;
}

let me = null;
let tab = 'overview';

function viewLogin(note) {
  who.hidden = true;
  const msg = h('p', { class: 'msg' + (note ? ' err' : ''), role: 'status' }, note || '');
  const keyIn = h('input', { type: 'password', id: 'key', autocomplete: 'current-password', spellcheck: 'false' });
  const remember = h('input', { type: 'checkbox', id: 'remember' });
  app.replaceChildren(
    h('h1', {}, 'Verwaltung'),
    h('p', { class: 'lead' }, 'Nur für die Inhaber von klimaimnetz.de. Melde dich mit deinem persönlichen Verwaltungs-Schlüssel an.'),
    h('form', { class: 'panel', style: 'max-width:520px', onsubmit: async (e) => {
      e.preventDefault();
      const k = keyIn.value.trim();
      if (!k) return;
      setKey(k, remember.checked);
      try { await load(); } catch (err) { clearKey(); msg.className = 'msg err'; msg.textContent = err.status === 401 ? 'Dieser Schlüssel ist ungültig.' : err.message; }
    } },
      h('label', { for: 'key' }, 'Verwaltungs-Schlüssel'), keyIn,
      h('p', {}, h('label', { for: 'remember', class: 'small' }, remember, ' Auf diesem Gerät angemeldet bleiben')),
      h('button', { class: 'btn', type: 'submit' }, 'Anmelden'),
      msg,
    ),
  );
}

async function load() {
  me = await api('GET', '/api/admin/overview');
  who.hidden = false;
  document.getElementById('whoName').textContent = me.name;
  await show();
}

async function show() {
  try { me = { ...me, ...(await api('GET', '/api/admin/overview')) }; } catch {}
  const tabs = [['overview', 'Übersicht'], ['teachers', 'Lehrkräfte'], ['classes', 'Klassen'], ...(me.role === 'master' ? [['access', 'Zugänge']] : [])];
  const body = h('div');
  app.replaceChildren(
    h('h1', {}, 'Verwaltung'),
    h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([id, label]) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === id), onclick: () => { tab = id; show(); } }, label, id === 'teachers' && me.pendingApproval ? ` (${me.pendingApproval})` : ''))),
    body,
  );
  try {
    await ({ overview: tabOverview, teachers: tabTeachers, classes: tabClasses, access: tabAccess }[tab] || tabOverview)(body);
  } catch (err) {
    if (err.status === 401) { clearKey(); return viewLogin('Bitte melde dich erneut an.'); }
    body.replaceChildren(h('p', { class: 'panel empty' }, err.message));
  }
}

const act = async (fn, confirmText) => {
  if (confirmText && !confirm(confirmText)) return;
  try { await fn(); await show(); } catch (err) { alert(err.message); }
};

async function tabOverview(body) {
  const o = await api('GET', '/api/admin/overview');
  const tile = (v, l) => h('div', { class: 'panel stat' }, h('strong', {}, v), h('span', {}, l));
  body.replaceChildren(
    h('div', { class: 'grid cols3' },
      o.pendingApproval ? h('a', { class: 'panel stat attn', href: '#', onclick: (e) => { e.preventDefault(); tab = 'teachers'; show(); } }, h('strong', {}, o.pendingApproval), h('span', {}, o.pendingApproval === 1 ? 'Lehrkraft wartet auf Freischaltung →' : 'Lehrkräfte warten auf Freischaltung →')) : null,
      tile(o.teachers, 'Lehrkräfte'),
      tile(`${o.classes} (${o.openClasses} offen)`, 'Klassen'),
      tile(o.responses, 'Antworten insgesamt'),
      tile(o.responsesLast7Days, 'Antworten in den letzten 7 Tagen'),
      tile(o.avgCo2G == null ? '–' : `${num(o.avgCo2G, 0)} g`, 'CO₂ pro Tag im Schnitt (Beispielwerte)'),
    ),
    h('p', { class: 'muted small', style: 'margin-top:20px' }, 'Antworten enthalten keine Namen. Hier siehst du nur Summen, einzelne Klassen findest du unter „Klassen“.'),
  );
}

const STATUS = {
  pending_email: ['E-Mail offen', 'closed'],
  pending_approval: ['Wartet auf Freischaltung', 'wait'],
  approved: ['Freigeschaltet', ''],
  blocked: ['Gesperrt', 'closed'],
  legacy: ['Altes Schlüssel-Konto', 'closed'],
};

const download = async (url, filename) => {
  try {
    const res = await api('GET', url, null, { raw: true });
    const href = URL.createObjectURL(await res.blob());
    const a = h('a', { href, download: filename });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 2000);
  } catch (err) { alert(err.message); }
};

async function tabTeachers(body) {
  const { teachers } = await api('GET', '/api/admin/teachers');
  const order = { pending_approval: 0, pending_email: 1, approved: 2, blocked: 3, legacy: 4 };
  teachers.sort((x, y) => order[x.status] - order[y.status] || y.id - x.id);
  const setStatus = (t, status, ask) => act(() => api('POST', `/api/admin/teachers/${t.id}/status`, { status }), ask);

  const actions = (t) => {
    const del = h('button', { class: 'ghost danger small', type: 'button', onclick: () => act(() => api('DELETE', `/api/admin/teachers/${t.id}`), `Konto „${t.name}“ mit ${t.classes} Klassen und ${t.responses} Antworten endgültig löschen?`) }, 'Löschen');
    const approve = h('button', { class: 'btn small', type: 'button', onclick: () => setStatus(t, 'approved', t.status === 'pending_email' ? `Die E-Mail-Adresse von „${t.name}“ ist noch nicht bestätigt. Trotzdem freischalten?` : null) }, 'Freischalten');
    const block = h('button', { class: 'ghost small', type: 'button', onclick: () => setStatus(t, 'blocked', `„${t.name}“ sperren? Die Anmeldung endet sofort.`) }, 'Sperren');
    const unblock = h('button', { class: 'ghost small', type: 'button', onclick: () => setStatus(t, 'approved') }, 'Entsperren');
    if (t.status === 'pending_approval' || t.status === 'pending_email') return [approve, ' ', block, ' ', del];
    if (t.status === 'approved') return [block, ' ', del];
    if (t.status === 'blocked') return [unblock, ' ', del];
    return [del];
  };

  body.replaceChildren(
    h('div', { class: 'tools', style: 'margin-bottom:14px' },
      h('p', { class: 'muted small', style: 'margin:0' }, 'Neue Lehrkräfte registrieren sich selbst, bestätigen ihre E-Mail-Adresse und erscheinen hier zur Freischaltung.'),
      h('span', { class: 'sp' }),
      h('button', { class: 'ghost small', type: 'button', onclick: () => download('/api/admin/newsletter.csv', 'newsletter.csv') }, 'Newsletter-Liste (CSV)')),
    teachers.length
      ? h('div', { class: 'panel scroll' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Name', 'E-Mail', 'Status', 'Newsletter', 'Klassen', 'Antworten', ''].map((t, i) => h('th', { class: i < 3 ? 'l' : '' }, t)))),
          h('tbody', {}, teachers.map((t) => h('tr', {},
            h('td', { class: 'l' }, t.name || h('span', { class: 'muted' }, '(ohne Namen)')),
            h('td', { class: 'l' }, t.email || h('span', { class: 'muted' }, '–')),
            h('td', { class: 'l' }, h('span', { class: 'pill ' + STATUS[t.status]?.[1] }, STATUS[t.status]?.[0] ?? t.status)),
            h('td', {}, t.newsletter && t.verifiedAt ? 'Ja' : '–'),
            h('td', {}, t.classes), h('td', {}, t.responses),
            h('td', { style: 'white-space:nowrap' }, actions(t)))))))
      : h('p', { class: 'panel empty' }, 'Noch keine Lehrkräfte.'));
}

async function tabClasses(body) {
  const { classes } = await api('GET', '/api/admin/classes');
  const csv = (c) => download(`/api/admin/classes/${c.code}/export.csv`, `klasse-${c.code}.csv`);
  body.replaceChildren(classes.length
    ? h('div', { class: 'panel scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Klasse', 'Code', 'Lehrkraft', 'Status', 'Antworten', 'Ø CO₂', ''].map((t, i) => h('th', { class: i < 4 ? 'l' : '' }, t)))),
        h('tbody', {}, classes.map((c) => h('tr', {},
          h('td', { class: 'l' }, c.name), h('td', { class: 'l' }, h('span', { class: 'code' }, c.displayCode)), h('td', { class: 'l' }, c.teacher || '–'),
          h('td', { class: 'l' }, h('span', { class: 'pill' + (c.open ? '' : ' closed') }, c.open ? 'Offen' : 'Geschlossen')),
          h('td', {}, c.responseCount), h('td', {}, c.avgCo2G == null ? '–' : `${num(c.avgCo2G, 0)} g`),
          h('td', { style: 'white-space:nowrap' },
            h('button', { class: 'ghost small', type: 'button', onclick: () => act(() => api('PATCH', `/api/admin/classes/${c.code}`, { open: !c.open })) }, c.open ? 'Schließen' : 'Öffnen'), ' ',
            h('button', { class: 'ghost small', type: 'button', disabled: !c.responseCount, onclick: () => csv(c) }, 'CSV'), ' ',
            h('button', { class: 'ghost danger small', type: 'button', onclick: () => act(() => api('DELETE', `/api/admin/classes/${c.code}`), `Klasse „${c.name}“ mit allen Antworten löschen?`) }, 'Löschen')))))))
    : h('p', { class: 'panel empty' }, 'Noch keine Klassen.'));
}

async function tabAccess(body) {
  const { max, owners } = await api('GET', '/api/admin/access');
  const msg = h('p', { class: 'msg', role: 'status' });
  const nameIn = h('input', { type: 'text', id: 'oname', maxlength: '60', placeholder: 'Name des Inhabers', autocomplete: 'off', required: true });
  const slots = [...owners.map((o) => h('div', { class: 'slot' },
      h('span', { class: 'nm' }, o.name),
      h('span', { class: 'muted small' }, `angelegt ${date(o.createdAt)} · zuletzt aktiv ${date(o.lastSeen)}`),
      h('button', { class: 'ghost danger small', type: 'button', onclick: () => act(() => api('DELETE', `/api/admin/access/${o.id}`), `Zugang von „${o.name}“ entfernen? Der Schlüssel funktioniert danach nicht mehr.`) }, 'Entfernen'))),
    ...Array.from({ length: max - owners.length }, (_, i) => h('div', { class: 'slot free' }, `Zugang ${owners.length + i + 1} ist frei`))];

  body.replaceChildren(...[
    h('div', { class: 'panel' },
      h('h2', {}, `Zugänge für Inhaber (${owners.length} von ${max})`),
      h('p', { class: 'muted' }, 'Jede Person bekommt einen eigenen Schlüssel und sieht die komplette Verwaltung. Zugänge verwalten kann nur der Hauptschlüssel (ADMIN_TOKEN auf dem Server).'),
      slots,
    ),
    owners.length < max && h('form', { class: 'panel', onsubmit: async (e) => {
      e.preventDefault();
      try {
        const { key } = await api('POST', '/api/admin/access', { name: nameIn.value });
        showNewKey(nameIn.value, key);
      } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; }
    } },
      h('h3', {}, 'Neuen Zugang anlegen'),
      h('div', { class: 'row', style: 'margin-top:12px' },
        h('div', { class: 'grow' }, h('label', { for: 'oname' }, 'Name'), nameIn),
        h('button', { class: 'btn', type: 'submit' }, 'Schlüssel erzeugen')),
      msg),
  ].filter(Boolean));
}

function showNewKey(name, key, what = 'Verwaltungs-Schlüssel') {
  const copied = h('span', { class: 'msg ok', role: 'status' });
  app.replaceChildren(
    h('h1', {}, `${what} für ${name}`),
    h('div', { class: 'panel' },
      h('p', {}, 'Gib diesen Schlüssel jetzt weiter. Er wird nur dieses eine Mal angezeigt und kann nicht wiederhergestellt werden. Bei Verlust entfernst du den Zugang und legst einen neuen an.'),
      h('div', { class: 'keybox' }, key),
      h('div', { class: 'tools' },
        h('button', { class: 'btn small', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(key); copied.textContent = 'Kopiert.'; } catch { copied.textContent = 'Bitte markieren und kopieren.'; } } }, 'Kopieren'), copied,
        h('span', { class: 'sp' }),
        h('button', { class: 'btn', type: 'button', onclick: show }, 'Fertig')),
    ),
  );
}

document.getElementById('logout').addEventListener('click', () => { clearKey(); me = null; viewLogin(); });
(async () => {
  if (!getKey()) return viewLogin();
  try { await load(); } catch (err) { clearKey(); viewLogin(err.status === 401 ? 'Dein Schlüssel ist nicht mehr gültig.' : err.message); }
})();
