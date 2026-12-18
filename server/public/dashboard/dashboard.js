import { confirmDialog, promptDialog, toast, showCodeFullscreen } from '/assets/ui.js';
// Lehrkräfte-Dashboard. Alle Texte werden per textContent gesetzt, nie als HTML.
const app = document.getElementById('app');
const who = document.getElementById('who');
const LABELS = { streaming: 'Streaming', scrolling: 'Scrollen', videocalls: 'Videocalls' };
const KEY = 'klima.teacherKey';

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // CSSOM, von der CSP erlaubt
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};
const num = (n, d = 1) => Number(n).toLocaleString('de-DE', { maximumFractionDigits: d });
const hm = (m) => `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;

async function api(method, url, body, { raw = false } = {}) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw && res.ok) return res;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Fehler ${res.status}`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

let refreshTimer = 0;
const stopRefresh = () => clearInterval(refreshTimer);
let account = null;

const field = (id, label, attrs = {}) => {
  const input = h('input', { id, name: id, ...attrs });
  return [h('label', { for: id }, label), input, input];
};
const lab = (id, label, attrs) => { const [l, i] = field(id, label, attrs); return { node: h('div', { style: 'margin-bottom:14px' }, l, i), input: i }; };
const note = () => h('p', { class: 'msg', role: 'status' });
const say = (el, text, kind) => { el.className = 'msg' + (kind ? ' ' + kind : ''); el.textContent = text; };

// ---- Ansicht: Anmelden / Registrieren ----
function viewAuth(mode = 'login', info) {
  stopRefresh();
  who.hidden = true;
  const msg = note();
  if (info) say(msg, info.text, info.kind);

  const tabs = h('div', { class: 'tabs', role: 'tablist' },
    ['login', 'register'].map((m) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === m), onclick: () => viewAuth(m) }, m === 'login' ? 'Anmelden' : 'Registrieren')));

  let form;
  if (mode === 'login') {
    const email = lab('email', 'E-Mail', { type: 'email', autocomplete: 'username', required: true });
    const pw = lab('password', 'Passwort', { type: 'password', autocomplete: 'current-password', required: true });
    form = h('form', { class: 'panel', onsubmit: async (e) => {
      e.preventDefault();
      say(msg, 'Melde an …');
      try {
        account = await api('POST', '/api/auth/login', { email: email.input.value, password: pw.input.value });
        location.hash = '#/';
        route();
      } catch (err) {
        say(msg, err.message, err.code === 'pending_approval' || err.code === 'pending_email' ? '' : 'err');
      }
    } },
      email.node, pw.node,
      h('button', { class: 'btn', type: 'submit' }, 'Anmelden'),
      h('p', { class: 'small' }, h('a', { href: '#/forgot' }, 'Passwort vergessen?')),
      msg);
  } else {
    const name = lab('name', 'Dein Name', { type: 'text', autocomplete: 'name', required: true, maxlength: '80' });
    const email = lab('email', 'E-Mail (am besten die Schul-Adresse)', { type: 'email', autocomplete: 'username', required: true, maxlength: '120' });
    const pw = lab('password', 'Passwort (mindestens 10 Zeichen)', { type: 'password', autocomplete: 'new-password', required: true, minlength: '10', maxlength: '200' });
    const news = h('input', { type: 'checkbox', id: 'news' });
    const trap = h('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true', style: 'position:absolute;left:-9999px;width:1px;height:1px' });
    form = h('form', { class: 'panel', onsubmit: async (e) => {
      e.preventDefault();
      say(msg, 'Sende …');
      try {
        const r = await api('POST', '/api/auth/register', { name: name.input.value, email: email.input.value, password: pw.input.value, newsletter: news.checked, website: trap.value });
        viewMessage('Fast geschafft', [r.message, 'Klicke in der E-Mail auf den Bestätigungslink. Danach prüfen wir dein Konto und schalten es frei. Du bekommst dazu noch eine E-Mail.']);
      } catch (err) { say(msg, err.message, 'err'); }
    } },
      h('p', { class: 'muted' }, 'Das Dashboard ist für Lehrkräfte. Wir schalten jedes Konto von Hand frei.'),
      name.node, email.node, pw.node, trap,
      h('p', {}, h('label', { for: 'news', class: 'small' }, news, ' Ich möchte gelegentlich Neuigkeiten zu klimaimnetz.de per E-Mail bekommen (freiwillig, jederzeit im Konto abbestellbar).')),
      h('p', { class: 'muted small' }, 'Wir speichern deinen Namen, deine E-Mail-Adresse und dein Passwort (nur als Prüfwert). Du brauchst sie zum Anmelden und damit wir dich freischalten und erreichen können. Gelöscht wird alles, wenn du uns darum bittest.'),
      h('button', { class: 'btn', type: 'submit' }, 'Konto beantragen'),
      msg);
  }
  app.replaceChildren(
    h('h1', {}, 'Dashboard für Lehrkräfte'),
    h('p', { class: 'lead' }, 'Erstelle einen Klassencode, gib ihn deiner Klasse und sieh ohne Namen, wie viel digitale Zeit zusammenkommt.'),
    tabs, h('div', { style: 'max-width:560px' }, form));
}

function viewMessage(title, lines, extra) {
  app.replaceChildren(h('h1', {}, title), h('div', { class: 'panel', style: 'max-width:620px' }, lines.map((l) => h('p', {}, l)), extra, h('p', {}, h('a', { class: 'btn small', href: '#/login' }, 'Zur Anmeldung'))));
}

function viewForgot() {
  who.hidden = true;
  const msg = note();
  const email = lab('email', 'E-Mail', { type: 'email', autocomplete: 'username', required: true });
  app.replaceChildren(
    h('h1', {}, 'Passwort vergessen'),
    h('form', { class: 'panel', style: 'max-width:560px', onsubmit: async (e) => {
      e.preventDefault();
      try { const r = await api('POST', '/api/auth/forgot', { email: email.input.value }); say(msg, r.message, 'ok'); } catch (err) { say(msg, err.message, 'err'); }
    } }, h('p', { class: 'muted' }, 'Wir schicken dir einen Link zum Zurücksetzen.'), email.node, h('button', { class: 'btn', type: 'submit' }, 'Link senden'), msg,
      h('p', { class: 'small' }, h('a', { href: '#/login' }, '← Zurück zur Anmeldung'))));
}

function viewReset(token) {
  who.hidden = true;
  const msg = note();
  const pw = lab('password', 'Neues Passwort (mindestens 10 Zeichen)', { type: 'password', autocomplete: 'new-password', required: true, minlength: '10', maxlength: '200' });
  app.replaceChildren(
    h('h1', {}, 'Neues Passwort'),
    h('form', { class: 'panel', style: 'max-width:560px', onsubmit: async (e) => {
      e.preventDefault();
      try { await api('POST', '/api/auth/reset', { token, password: pw.input.value }); viewAuth('login', { text: 'Dein Passwort ist geändert. Du kannst dich jetzt anmelden.', kind: 'ok' }); location.hash = '#/login'; } catch (err) { say(msg, err.message, 'err'); }
    } }, pw.node, h('button', { class: 'btn', type: 'submit' }, 'Passwort speichern'), msg));
}

async function viewVerify(token) {
  who.hidden = true;
  app.replaceChildren(h('h1', {}, 'E-Mail bestätigen'), h('p', { class: 'lead' }, 'Einen Moment …'));
  try {
    const r = await api('POST', '/api/auth/verify', { token });
    viewMessage('E-Mail bestätigt', r.status === 'approved'
      ? ['Danke! Dein Konto ist bereits freigeschaltet.']
      : ['Danke! Wir prüfen dein Konto und schalten es frei. Du bekommst dann eine E-Mail.']);
  } catch (err) { viewMessage('Das hat nicht geklappt', [err.message]); }
}

// ---- Ansicht: Klassenliste ----
async function viewClasses() {
  const me = await api('GET', '/api/me');
  who.hidden = false;
  document.getElementById('whoName').textContent = me.name;
  document.getElementById('adminLink').hidden = me.role !== 'owner';
  const msg = note();
  const nameIn = h('input', { type: 'text', id: 'cname', maxlength: '60', placeholder: 'z. B. 8b Biologie', autocomplete: 'off', required: true });

  const list = me.classes.length
    ? h('div', { class: 'grid cols3' }, me.classes.map((c) =>
        h('a', { class: 'panel card', href: `#/class/${c.code}` },
          h('span', { class: 'pill' + (c.open ? '' : ' closed') }, c.open ? 'Offen' : 'Geschlossen'),
          h('h3', {}, c.name),
          h('span', { class: 'code' }, c.displayCode),
          h('span', { class: 'muted small' }, `${c.responseCount} ${c.responseCount === 1 ? 'Antwort' : 'Antworten'}`),
        )))
    : h('p', { class: 'panel empty' }, 'Noch keine Klasse. Lege unten deine erste an.');

  app.replaceChildren(
    h('h1', {}, me.name ? `Hallo, ${me.name}` : 'Meine Klassen'),
    h('p', { class: 'lead' }, 'Jede Klasse hat einen eigenen Code. Die Klasse gibt ihn auf klimaimnetz.de im CO₂-Check ein.'),
    list,
    h('form', { class: 'panel', onsubmit: async (e) => {
      e.preventDefault();
      try {
        const c = await api('POST', '/api/classes', { name: nameIn.value });
        location.hash = `#/class/${c.code}`;
      } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; }
    } },
      h('h2', {}, 'Neue Klasse'),
      h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('label', { for: 'cname' }, 'Name der Klasse oder Gruppe'), nameIn),
        h('button', { class: 'btn', type: 'submit' }, 'Code erzeugen'),
      ),
      msg,
    ),
  );
}

// ---- Ansicht: Konto ----
async function viewAccount() {
  const a = await api('GET', '/api/auth/me');
  who.hidden = false;
  const msg = note();
  const news = h('input', { type: 'checkbox', id: 'news', checked: a.newsletter });
  app.replaceChildren(
    h('a', { class: 'back', href: '#/' }, '← Meine Klassen'),
    h('h1', {}, 'Konto'),
    h('div', { class: 'panel', style: 'max-width:620px' },
      h('p', {}, h('strong', {}, a.name), h('br'), a.email),
      h('p', {}, h('label', { for: 'news' }, news, ' Neuigkeiten per E-Mail bekommen')),
      h('button', { class: 'btn small', type: 'button', onclick: async () => {
        try { await api('PATCH', '/api/auth/me', { newsletter: news.checked }); say(msg, news.checked ? 'Du bekommst Neuigkeiten.' : 'Du bekommst keine Neuigkeiten mehr.', 'ok'); } catch (err) { say(msg, err.message, 'err'); }
      } }, 'Speichern'),
      msg,
      h('p', { class: 'muted small' }, 'Konto oder Daten löschen lassen: schreib uns kurz per E-Mail.'),
    ),
  );
}

// ---- Ansicht: eine Klasse ----
async function viewClass(code) {
  stopRefresh();
  const body = h('div');
  const status = h('span', { class: 'muted small' });
  app.replaceChildren(h('a', { class: 'back', href: '#/' }, '← Alle Klassen'), body);
  who.hidden = false;
  let busy = false;

  async function load() {
    if (busy) return;
    busy = true;
    try {
      render(await api('GET', `/api/classes/${code}`));
      status.textContent = 'Aktualisiert ' + new Date().toLocaleTimeString('de-DE');
    } catch (err) {
      if (err.status === 401) { stopRefresh(); return viewAuth('login', { text: 'Bitte melde dich erneut an.', kind: 'err' }); }
      if (err.status === 404) { stopRefresh(); body.replaceChildren(h('p', { class: 'panel empty' }, 'Diese Klasse gibt es nicht (mehr).')); return; }
      status.textContent = err.message;
    } finally { busy = false; }
  }

  async function act(fn, confirmText) {
    if (confirmText && !(await confirmDialog(confirmText, '', 'Bestätigen'))) return;
    try { await fn(); await load(); } catch (err) { toast(err.message, 'err'); }
  }

  function render({ class: c, stats, responses }) {
    const joinUrl = `${location.origin}/#check`;
    const total = stats.totalCo2G;

    const rename = async () => {
      const n = await promptDialog('Klasse umbenennen', c.name, 'Neuer Name der Klasse');
      if (n && n.trim() && n.trim() !== c.name) act(() => api('PATCH', `/api/classes/${c.code}`, { name: n }));
    };
    const download = async () => {
      try {
        const res = await api('GET', `/api/classes/${c.code}/export.csv`, null, { raw: true });
        const url = URL.createObjectURL(await res.blob());
        const a = h('a', { href: url, download: `klasse-${c.code}.csv` });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      } catch (err) { toast(err.message, 'err'); }
    };

    const max = stats.averages ? Math.max(1, ...Object.values(stats.averages)) : 1;
    const histMax = Math.max(1, ...stats.histogram.map((b) => b.count));
    const shareMax = stats.shares ? Math.max(0.1, ...stats.shares.map((s) => s.co2G)) : 1;

    body.replaceChildren(...[
      h('section', { class: 'panel dark' },
        h('div', { class: 'row' },
          h('div', { class: 'grow' },
            h('span', { class: 'pill' + (c.open ? '' : ' closed') }, c.open ? 'Nimmt Antworten an' : 'Geschlossen'),
            h('h1', {}, c.name),
            h('p', {}, 'Klassencode für deine Klasse'),
            h('div', { class: 'code huge', 'aria-label': `Klassencode ${c.displayCode.split('').join(' ')}` }, c.displayCode),
            h('p', {}, h('button', { class: 'btn lime small', type: 'button', onclick: () => showCodeFullscreen(c.displayCode, c.name) }, 'Code groß anzeigen (Beamer)')),
            h('p', { class: 'small' }, 'Eingeben unter ', h('a', { href: joinUrl, target: '_blank', rel: 'noopener' }, 'klimaimnetz.de → CO₂-Check'), ' im Feld „Klassencode“.'),
          ),
        ),
      ),
      h('div', { class: 'tools', style: 'margin:18px 0' },
        h('button', { class: 'btn small', type: 'button', onclick: () => act(() => api('PATCH', `/api/classes/${c.code}`, { open: !c.open })) }, c.open ? 'Abgabe schließen' : 'Abgabe wieder öffnen'),
        h('button', { class: 'ghost', type: 'button', onclick: rename }, 'Umbenennen'),
        h('button', { class: 'ghost', type: 'button', onclick: download, disabled: !stats.count }, 'CSV herunterladen'),
        h('button', { class: 'ghost', type: 'button', onclick: () => window.print() }, 'Drucken'),
        h('span', { class: 'sp' }),
        status,
        h('button', { class: 'ghost danger', type: 'button', onclick: () => act(async () => { await api('DELETE', `/api/classes/${c.code}`); location.hash = '#/'; }, `Klasse „${c.name}“ mit allen Antworten endgültig löschen?`) }, 'Klasse löschen'),
      ),
      stats.count === 0
        ? h('p', { class: 'panel empty' }, 'Noch keine Antworten. Sobald die ersten Schüler:innen senden, erscheint die Auswertung hier. Die Seite aktualisiert sich selbst.')
        : [
            h('div', { class: 'grid cols4' },
              h('div', { class: 'panel stat' }, h('strong', {}, stats.count), h('span', {}, stats.count === 1 ? 'Antwort' : 'Antworten')),
              h('div', { class: 'panel stat' }, h('strong', {}, `${num(total.avg, 0)} g`), h('span', {}, 'CO₂ pro Tag im Schnitt')),
              h('div', { class: 'panel stat' }, h('strong', {}, `${num(total.median, 0)} g`), h('span', {}, `Median (${num(total.min, 0)} bis ${num(total.max, 0)} g)`)),
              h('div', { class: 'panel stat' }, h('strong', {}, LABELS[stats.biggest]), h('span', {}, 'größter Posten im Schnitt')),
            ),
            h('div', { class: 'grid cols2', style: 'margin-top:20px' },
              h('section', { class: 'panel' },
                h('h3', {}, 'Durchschnittliche Zeit pro Tag'),
                h('ul', { class: 'bars', style: 'margin-top:16px' }, Object.entries(stats.averages).map(([k, v], i) =>
                  h('li', {}, h('span', {}, LABELS[k]), h('div', { class: 'bar', role: 'img', 'aria-label': `${LABELS[k]}: ${hm(Math.round(v))}` }, h('i', { class: i ? 'l' + (i + 1) : '', style: `width:${(v / max) * 100}%` })), h('output', {}, hm(Math.round(v)))))),
              ),
              h('section', { class: 'panel' },
                h('h3', {}, 'Woher das CO₂ kommt (Beispielwerte)'),
                h('ul', { class: 'bars', style: 'margin-top:16px' }, stats.shares.map((s, i) =>
                  h('li', {}, h('span', {}, LABELS[s.category]), h('div', { class: 'bar', role: 'img', 'aria-label': `${LABELS[s.category]}: ${num(s.co2G)} Gramm` }, h('i', { class: i ? 'l' + (i + 1) : '', style: `width:${(s.co2G / shareMax) * 100}%` })), h('output', {}, `${num(s.co2G)} g`)))),
              ),
            ),
            h('section', { class: 'panel' },
              h('h3', {}, 'Verteilung: CO₂ pro Person und Tag'),
              h('div', { class: 'hist', role: 'img', 'aria-label': 'Balkendiagramm der Verteilung' }, stats.histogram.map((b) =>
                h('div', {}, h('output', {}, b.count), h('i', { style: `height:${(b.count / histMax) * 100}%` }), h('span', { class: 'small muted' }, stats.histogram.length === 1 ? `${num(b.from, 0)} g` : `${num(b.from, 0)}–${num(b.to, 0)}`)))),
              h('p', { class: 'muted small' }, 'Gramm CO₂ pro Tag. Basis sind Beispielwerte (Streaming 60, Scrollen 15, Videocalls 40 g pro Stunde), keine belegten Emissionsfaktoren.'),
            ),
            h('section', { class: 'panel' },
              h('div', { class: 'tools' }, h('h3', {}, 'Einzelne Antworten (ohne Namen, nach CO₂ sortiert)'), h('span', { class: 'sp' }),
                h('button', { class: 'ghost danger', type: 'button', onclick: () => act(() => api('DELETE', `/api/classes/${c.code}/responses`), `Alle ${stats.count} Antworten dieser Klasse löschen?`) }, 'Alle löschen')),
              h('div', { class: 'scroll' }, h('table', {},
                h('thead', {}, h('tr', {}, h('th', {}, 'Nr.'), h('th', {}, 'Streaming'), h('th', {}, 'Scrollen'), h('th', {}, 'Videocalls'), h('th', {}, 'CO₂ / Tag'), h('th', {}, ''))),
                h('tbody', {}, responses.map((r, i) => h('tr', {},
                  h('td', {}, i + 1), h('td', {}, hm(r.streaming)), h('td', {}, hm(r.scrolling)), h('td', {}, hm(r.videocalls)), h('td', {}, `${num(r.co2G)} g`),
                  h('td', {}, h('button', { class: 'ghost small', type: 'button', 'aria-label': `Antwort ${i + 1} löschen`, onclick: () => act(() => api('DELETE', `/api/classes/${c.code}/responses/${r.id}`), `Antwort ${i + 1} löschen?`) }, '×')))))),
              ),
            ),
          ],
    ].flat());
  }

  await load();
  refreshTimer = setInterval(() => { if (!document.hidden) load(); }, 10000);
}

// ---- Routing ----
async function route() {
  stopRefresh();
  const h1 = location.hash;
  let m;
  if ((m = /^#\/verify\/([\w-]+)$/.exec(h1))) return viewVerify(m[1]);
  if ((m = /^#\/reset\/([\w-]+)$/.exec(h1))) return viewReset(m[1]);
  if (h1 === '#/forgot') return viewForgot();
  if (h1 === '#/login') return viewAuth('login');
  try {
    if (h1 === '#/account') return await viewAccount();
    m = /^#\/class\/([A-Za-z0-9]{6})$/.exec(h1);
    if (m) await viewClass(m[1].toUpperCase());
    else await viewClasses();
  } catch (err) {
    if (err.status === 401) viewAuth('login');
    else app.replaceChildren(h('p', { class: 'panel empty' }, err.message));
  }
}
document.getElementById('logout').addEventListener('click', async () => {
  stopRefresh();
  try { await api('POST', '/api/auth/logout'); } catch {}
  account = null;
  location.hash = '#/login';
  viewAuth('login');
});
addEventListener('hashchange', route);
route();
