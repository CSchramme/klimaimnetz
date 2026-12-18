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

// ---- Schlüssel (nur im Browser, wird als Bearer-Token gesendet) ----
const getKey = () => localStorage.getItem(KEY) || sessionStorage.getItem(KEY);
const setKey = (k, remember) => {
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(KEY);
  (remember ? localStorage : sessionStorage).setItem(KEY, k);
};
const clearKey = () => {
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(KEY);
};

async function api(method, url, body, { raw = false, headers = {} } = {}) {
  const key = getKey();
  const res = await fetch(url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw && res.ok) return res;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Fehler ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

let refreshTimer = 0;
const stopRefresh = () => clearInterval(refreshTimer);

// ---- Ansicht: Anmeldung ----
function viewLogin(note) {
  who.hidden = true;
  const msg = h('p', { class: 'msg' + (note ? ' err' : ''), role: 'status' }, note || '');
  const keyIn = h('input', { type: 'password', id: 'key', autocomplete: 'current-password', placeholder: 'lk_…', spellcheck: 'false' });
  const remember = h('input', { type: 'checkbox', id: 'remember', checked: true });
  const nameIn = h('input', { type: 'text', id: 'tname', maxlength: '80', placeholder: 'z. B. Frau Muster (optional)', autocomplete: 'off' });
  const adminIn = h('input', { type: 'password', id: 'admin', autocomplete: 'off', placeholder: 'Nur falls der Server einen verlangt' });

  const login = async (e) => {
    e.preventDefault();
    const k = keyIn.value.trim();
    if (!k) return;
    setKey(k, remember.checked);
    try {
      await api('GET', '/api/me');
      location.hash = '#/';
      route();
    } catch (err) {
      clearKey();
      msg.className = 'msg err';
      msg.textContent = err.status === 401 ? 'Dieser Schlüssel ist ungültig.' : err.message;
    }
  };
  const create = async (e) => {
    e.preventDefault();
    try {
      const { key } = await api('POST', '/api/teachers', { name: nameIn.value }, { headers: adminIn.value ? { 'X-Admin-Token': adminIn.value } : {} });
      setKey(key, true);
      viewNewKey(key);
    } catch (err) {
      msg.className = 'msg err';
      msg.textContent = err.message;
    }
  };

  app.replaceChildren(
    h('h1', {}, 'Dashboard für Lehrkräfte'),
    h('p', { class: 'lead' }, 'Erstelle einen Klassen-Code, gib ihn deiner Klasse und sieh ohne Namen, wie viel digitale Zeit zusammenkommt.'),
    h('div', { class: 'grid cols2' },
      h('form', { class: 'panel', onsubmit: login },
        h('h2', {}, 'Anmelden'),
        h('p', { class: 'muted' }, 'Du hast schon einen Schlüssel? Dann trage ihn hier ein.'),
        h('label', { for: 'key' }, 'Lehrkräfte-Schlüssel'), keyIn,
        h('p', {}, h('label', { for: 'remember', class: 'small' }, remember, ' Auf diesem Gerät angemeldet bleiben')),
        h('button', { class: 'btn', type: 'submit' }, 'Anmelden'),
      ),
      h('form', { class: 'panel', onsubmit: create },
        h('h2', {}, 'Neu hier?'),
        h('p', { class: 'muted' }, 'Du bekommst einen persönlichen Schlüssel. Er ersetzt Benutzername und Passwort.'),
        h('label', { for: 'tname' }, 'Dein Name'), nameIn,
        h('details', {}, h('summary', {}, 'Admin-Token'), h('p', {}, adminIn)),
        h('button', { class: 'btn lime', type: 'submit' }, 'Schlüssel erzeugen'),
      ),
    ),
    msg,
  );
}

function viewNewKey(key) {
  const copied = h('span', { class: 'msg ok', role: 'status' });
  app.replaceChildren(
    h('h1', {}, 'Dein Schlüssel'),
    h('div', { class: 'panel' },
      h('p', {}, 'Speichere ihn jetzt, zum Beispiel in deinem Passwortmanager. Wir können ihn nicht wiederherstellen. Wer den Schlüssel hat, sieht deine Klassen.'),
      h('div', { class: 'keybox', id: 'keybox' }, key),
      h('div', { class: 'tools' },
        h('button', { class: 'btn small', type: 'button', onclick: async () => {
          try { await navigator.clipboard.writeText(key); copied.textContent = 'Kopiert.'; } catch { copied.textContent = 'Bitte markieren und kopieren.'; }
        } }, 'Kopieren'),
        copied,
        h('span', { class: 'sp' }),
        h('button', { class: 'btn', type: 'button', onclick: () => { location.hash = '#/'; route(); } }, 'Weiter zu meinen Klassen'),
      ),
    ),
  );
}

// ---- Ansicht: Klassenliste ----
async function viewClasses() {
  const me = await api('GET', '/api/me');
  who.hidden = false;
  const msg = h('p', { class: 'msg', role: 'status' });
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
    h('p', { class: 'lead' }, 'Jede Klasse hat einen eigenen Code. Schüler:innen geben ihn auf klimaimnetz.de im CO₂-Check ein.'),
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
      if (err.status === 401) return viewLogin('Bitte melde dich erneut an.');
      if (err.status === 404) { stopRefresh(); body.replaceChildren(h('p', { class: 'panel empty' }, 'Diese Klasse gibt es nicht (mehr).')); return; }
      status.textContent = err.message;
    } finally { busy = false; }
  }

  async function act(fn, confirmText) {
    if (confirmText && !confirm(confirmText)) return;
    try { await fn(); await load(); } catch (err) { alert(err.message); }
  }

  function render({ class: c, stats, responses }) {
    const joinUrl = `${location.origin}/#check`;
    const total = stats.totalCo2G;

    const rename = () => {
      const n = prompt('Neuer Name der Klasse:', c.name);
      if (n && n.trim() && n.trim() !== c.name) act(() => api('PATCH', `/api/classes/${c.code}`, { name: n }));
    };
    const download = async () => {
      try {
        const res = await api('GET', `/api/classes/${c.code}/export.csv`, null, { raw: true });
        const url = URL.createObjectURL(await res.blob());
        const a = h('a', { href: url, download: `klasse-${c.code}.csv` });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      } catch (err) { alert(err.message); }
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
            h('p', {}, 'Klassen-Code für die Schüler:innen'),
            h('div', { class: 'code huge', 'aria-label': `Klassen-Code ${c.displayCode.split('').join(' ')}` }, c.displayCode),
            h('p', { class: 'small' }, 'Eingeben unter ', h('a', { href: joinUrl, target: '_blank', rel: 'noopener' }, 'klimaimnetz.de → CO₂-Check'), ' im Feld „Klassen-Code“.'),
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
  if (!getKey()) return viewLogin();
  try {
    const m = /^#\/class\/([A-Za-z0-9]{6})$/.exec(location.hash);
    if (m) await viewClass(m[1].toUpperCase());
    else await viewClasses();
  } catch (err) {
    if (err.status === 401) { clearKey(); viewLogin('Dein Schlüssel ist nicht mehr gültig.'); }
    else app.replaceChildren(h('p', { class: 'panel empty' }, err.message));
  }
}
document.getElementById('logout').addEventListener('click', () => { clearKey(); stopRefresh(); location.hash = ''; viewLogin(); });
addEventListener('hashchange', route);
route();
