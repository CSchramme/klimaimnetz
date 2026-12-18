import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createMailer, sendSmtp, buildMessage } from '../src/mail.js';
import { computeStats } from '../src/store.js';
import { normalizeCode } from '../src/security.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MASTER = 'haupt-schluessel-123456';
const PW = 'ein-langes-passwort';
let server, base, db, mailer;
let n = 0;

before(async () => {
  const config = { ...loadConfig({ SITE_ROOT: path.join(here, '..', '..'), ADMIN_TOKEN: MASTER, BASE_URL: 'https://example.test', RATE_LIMITS: 'off' }), dbFile: ':memory:' };
  db = openDb(':memory:');
  mailer = createMailer(config, { log() {}, error() {} });
  ({ server } = createApp(config, db, mailer));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  db.close();
});

const call = (method, url, { body, key, cookie, headers = {} } = {}) =>
  fetch(base + url, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

const lastMail = (to) => [...mailer.sent].reverse().find((m) => m.to === to);
const tokenFrom = (mail, kind) => new RegExp(`#/${kind}/([A-Za-z0-9_-]+)`).exec(mail.text)[1];

/** Registrieren, E-Mail bestätigen, freischalten, anmelden. Gibt das Session-Cookie zurück. */
async function teacher(name = 'Frau Muster', extra = {}) {
  const email = `lehrkraft${++n}@schule.test`;
  const r = await call('POST', '/api/auth/register', { body: { email, password: PW, name, ...extra } });
  assert.equal(r.status, 202);
  assert.equal((await call('POST', '/api/auth/verify', { body: { token: tokenFrom(lastMail(email), 'verify') } })).status, 200);
  const list = (await (await call('GET', '/api/admin/teachers', { key: MASTER })).json()).teachers;
  const id = list.find((t) => t.email === email).id;
  assert.equal((await call('POST', `/api/admin/teachers/${id}/status`, { key: MASTER, body: { status: 'approved' } })).status, 200);
  const login = await call('POST', '/api/auth/login', { body: { email, password: PW } });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return { email, id, cookie };
}

test('Code-Normalisierung', () => {
  assert.equal(normalizeCode('k7m-4pq'), 'K7M4PQ');
  assert.equal(normalizeCode(' k7m 4pq '), 'K7M4PQ');
  assert.equal(normalizeCode('K7M-4P0'), null);
  assert.equal(normalizeCode('abc'), null);
});

test('Registrierung: Bestätigung, Freischaltung, Login-Sperren', async () => {
  const email = 'neu@schule.test';
  const bad = (b) => call('POST', '/api/auth/register', { body: b });
  assert.equal((await bad({ email: 'kaputt', password: PW, name: 'Anna' })).status, 400);
  assert.equal((await bad({ email, password: 'kurz', name: 'Anna' })).status, 400);
  assert.equal((await bad({ email, password: PW, name: '' })).status, 400);
  // Honigtopf: Bots bekommen 202, es entsteht aber nichts
  assert.equal((await bad({ email: 'bot@x.test', password: PW, name: 'Bot', website: 'http://spam' })).status, 202);
  assert.equal(lastMail('bot@x.test'), undefined);

  assert.equal((await bad({ email, password: PW, name: 'Anna Neu', newsletter: true })).status, 202);
  const m = lastMail(email);
  assert.match(m.subject, /bestätige/);
  assert.match(m.text, /Newsletter/);
  assert.match(m.text, /https:\/\/example\.test\/dashboard\/#\/verify\//);

  // Noch nicht bestätigt: kein Login
  let r = await call('POST', '/api/auth/login', { body: { email, password: PW } });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).code, 'pending_email');
  // Falsches Passwort verrät nichts
  assert.equal((await call('POST', '/api/auth/login', { body: { email, password: 'falsch-falsch-falsch' } })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'gibtsnicht@x.test', password: PW } })).status, 401);

  // Bestätigen (einmalig)
  const token = tokenFrom(m, 'verify');
  assert.equal((await call('POST', '/api/auth/verify', { body: { token } })).status, 200);
  assert.equal((await call('POST', '/api/auth/verify', { body: { token } })).status, 400);

  // Bestätigt, aber nicht freigeschaltet
  r = await call('POST', '/api/auth/login', { body: { email, password: PW } });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).code, 'pending_approval');
  const ov = await (await call('GET', '/api/admin/overview', { key: MASTER })).json();
  assert.ok(ov.pendingApproval >= 1);

  // Freischalten → Mail + Login geht
  const id = (await (await call('GET', '/api/admin/teachers', { key: MASTER })).json()).teachers.find((t) => t.email === email).id;
  await call('POST', `/api/admin/teachers/${id}/status`, { key: MASTER, body: { status: 'approved' } });
  assert.match(lastMail(email).subject, /freigeschaltet/);
  r = await call('POST', '/api/auth/login', { body: { email, password: PW } });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const c = cookie.split(';')[0];
  assert.equal((await (await call('GET', '/api/auth/me', { cookie: c })).json()).newsletter, true);

  // Sperren beendet die Sitzung sofort
  await call('POST', `/api/admin/teachers/${id}/status`, { key: MASTER, body: { status: 'blocked' } });
  assert.equal((await call('GET', '/api/auth/me', { cookie: c })).status, 401);
  r = await call('POST', '/api/auth/login', { body: { email, password: PW } });
  assert.equal((await r.json()).code, 'blocked');

  // Doppelte Registrierung: gleiche Antwort, aber Hinweis-Mail statt neuem Konto
  assert.equal((await bad({ email, password: PW, name: 'Anna Neu' })).status, 202);
  assert.match(lastMail(email).subject, /schon ein Konto/);
});

test('Newsletter-Liste nur für bestätigte Anmeldungen', async () => {
  const a = await teacher('Mit Newsletter', { newsletter: true });
  await teacher('Ohne Newsletter');
  const csv = await (await call('GET', '/api/admin/newsletter.csv', { key: MASTER })).text();
  assert.ok(csv.includes(a.email));
  assert.ok(!csv.includes('lehrkraft' + (n) + '@'), 'ohne Opt-in nicht in der Liste');
  // Abmelden im Konto
  await call('PATCH', '/api/auth/me', { cookie: a.cookie, body: { newsletter: false } });
  assert.ok(!(await (await call('GET', '/api/admin/newsletter.csv', { key: MASTER })).text()).includes(a.email));
});

test('Passwort vergessen und zurücksetzen', async () => {
  const t = await teacher('Reset Test');
  assert.equal((await call('POST', '/api/auth/forgot', { body: { email: 'gibtsnicht@x.test' } })).status, 202);
  assert.equal(mailer.sent.filter((m) => m.to === 'gibtsnicht@x.test').length, 0);
  assert.equal((await call('POST', '/api/auth/forgot', { body: { email: t.email } })).status, 202);
  const token = tokenFrom(lastMail(t.email), 'reset');
  assert.equal((await call('POST', '/api/auth/reset', { body: { token, password: 'kurz' } })).status, 400);
  assert.equal((await call('POST', '/api/auth/reset', { body: { token, password: 'ein-neues-passwort' } })).status, 200);
  assert.equal((await call('POST', '/api/auth/reset', { body: { token, password: 'noch-ein-passwort' } })).status, 400, 'Link nur einmal');
  assert.equal((await call('GET', '/api/auth/me', { cookie: t.cookie })).status, 401, 'alte Sitzung beendet');
  assert.equal((await call('POST', '/api/auth/login', { body: { email: t.email, password: PW } })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { body: { email: t.email, password: 'ein-neues-passwort' } })).status, 200);
});

test('Kein Schreiben von fremden Seiten (CSRF)', async () => {
  const t = await teacher();
  const r = await call('POST', '/api/classes', { cookie: t.cookie, body: { name: 'X' }, headers: { Origin: 'https://boese-seite.test' } });
  assert.equal(r.status, 403);
  const ok = await call('POST', '/api/classes', { cookie: t.cookie, body: { name: 'X' }, headers: { Origin: base } });
  assert.equal(ok.status, 201);
});

test('kompletter Ablauf: Klasse, Antworten, Auswertung', async () => {
  const t = await teacher();
  const k = { cookie: t.cookie };
  const created = await call('POST', '/api/classes', { ...k, body: { name: '  8b   Biologie ' } });
  assert.equal(created.status, 201);
  const cls = await created.json();
  assert.equal(cls.name, '8b Biologie');
  assert.match(cls.code, /^[A-HJ-NP-Z2-9]{6}$/);

  const info = await (await call('GET', `/api/join/${cls.displayCode.toLowerCase()}`)).json();
  assert.deepEqual(info, { name: '8b Biologie', open: true });

  const r1 = await call('POST', `/api/join/${cls.code}/responses`, { body: { streaming: 120, scrolling: 60, videocalls: 30 } });
  assert.equal(r1.status, 201);
  const a = await r1.json();
  assert.equal(a.co2G, 120 + 15 + 20);
  await call('POST', `/api/join/${cls.code}/responses`, { body: { streaming: 0, scrolling: 0, videocalls: 0 } });
  const upd = await (await call('POST', `/api/join/${cls.code}/responses`, { body: { streaming: 60, scrolling: 60, videocalls: 0, receipt: a.receipt } })).json();
  assert.equal(upd.updated, true);

  const detail = await (await call('GET', `/api/classes/${cls.code}`, k)).json();
  assert.equal(detail.stats.count, 2);
  assert.equal(detail.responses[0].co2G, 75);
  assert.ok(!('createdAt' in detail.responses[0]), 'keine Uhrzeiten für Lehrkräfte');
  assert.ok(!JSON.stringify(detail).includes(a.receipt));

  const csv = await (await call('GET', `/api/classes/${cls.code}/export.csv`, k)).text();
  assert.match(csv, /Streaming/);
  assert.equal(csv.trim().split('\r\n').length, 3);

  await call('PATCH', `/api/classes/${cls.code}`, { ...k, body: { open: false } });
  assert.equal((await call('POST', `/api/join/${cls.code}/responses`, { body: { streaming: 1, scrolling: 1, videocalls: 1 } })).status, 403);
  assert.equal((await call('DELETE', `/api/classes/${cls.code}/responses/${detail.responses[0].id}`, k)).status, 200);
  assert.equal((await (await call('DELETE', `/api/classes/${cls.code}/responses`, k)).json()).deleted, 1);
  assert.equal((await (await call('GET', '/api/me', k)).json()).classes.length, 1);
  assert.equal((await call('DELETE', `/api/classes/${cls.code}`, k)).status, 200);
  assert.equal((await call('GET', `/api/join/${cls.code}`)).status, 404);
});

test('Validierung und Berechtigungen', async () => {
  const t1 = await teacher();
  const t2 = await teacher();
  const cls = await (await call('POST', '/api/classes', { cookie: t1.cookie, body: { name: 'X' } })).json();
  for (const bad of [{ streaming: -1, scrolling: 0, videocalls: 0 }, { streaming: 721, scrolling: 0, videocalls: 0 }, { streaming: 1.5, scrolling: 0, videocalls: 0 }, { streaming: '5', scrolling: 0, videocalls: 0 }, { scrolling: 0, videocalls: 0 }]) {
    assert.equal((await call('POST', `/api/join/${cls.code}/responses`, { body: bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('GET', `/api/classes/${cls.code}`)).status, 401);
  assert.equal((await call('GET', `/api/classes/${cls.code}`, { cookie: 'kin_session=falsch_falsch_falsch_falsch' })).status, 401);
  assert.equal((await call('GET', `/api/classes/${cls.code}`, { cookie: t2.cookie })).status, 404);
  assert.equal((await call('DELETE', `/api/classes/${cls.code}`, { cookie: t2.cookie })).status, 404);
  assert.equal((await call('POST', '/api/classes', { cookie: t1.cookie, body: { name: '' } })).status, 400);
  assert.equal((await fetch(`${base}/api/join/${cls.code}/responses`, { method: 'POST', body: 'x' })).status, 415);
});

test('Auswertung', () => {
  const s = computeStats([
    { streaming: 60, scrolling: 0, videocalls: 0, co2G: 60 },
    { streaming: 0, scrolling: 60, videocalls: 0, co2G: 15 },
    { streaming: 0, scrolling: 0, videocalls: 60, co2G: 40 },
  ]);
  assert.equal(s.count, 3);
  assert.equal(s.totalCo2G.median, 40);
  assert.equal(s.histogram.reduce((x, b) => x + b.count, 0), 3);
  assert.equal(s.biggest, 'streaming');
  assert.equal(computeStats([]).count, 0);
});

test('Website, Versionsarchiv und altes System', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('x-klima-version'), /^v\d+\.\d+\.\d+/);
  assert.match(await home.text(), /klimaimnetz/);
  assert.match(await (await fetch(base + '/versions/')).text(), /v0\.8\.0/);
  assert.equal((await fetch(base + '/versions/v0.8.0/index.html')).status, 200);
  assert.equal((await fetch(base + '/versions/v0.5.0/v0.5.0.html')).status, 200);
  assert.equal((await fetch(base + '/versions/%2e%2e/server/package.json')).status, 404);
  assert.equal((await fetch(base + '/.well-known/acme-challenge/.htaccess')).status, 404);
  assert.equal((await fetch(base + '/dashboard/')).status, 200);
});

test('Verwaltung: Hauptschlüssel, 3 Inhaber-Zugänge, Rechte', async () => {
  assert.equal((await call('GET', '/api/admin/overview')).status, 401);
  assert.equal((await call('GET', '/api/admin/overview', { key: 'falscher-schluessel-123456' })).status, 401);
  assert.equal((await (await call('GET', '/api/admin/overview', { key: MASTER })).json()).role, 'master');

  const keys = [];
  for (const nm of ['Anna', 'Ben', 'Cem']) {
    const r = await call('POST', '/api/admin/access', { key: MASTER, body: { name: nm } });
    assert.equal(r.status, 201);
    keys.push((await r.json()).key);
  }
  assert.equal((await call('POST', '/api/admin/access', { key: MASTER, body: { name: 'Dora' } })).status, 400);

  const o = await (await call('GET', '/api/admin/overview', { key: keys[0] })).json();
  assert.equal(o.role, 'owner');
  assert.equal((await call('GET', '/api/admin/access', { key: keys[0] })).status, 403);

  // Inhaber dürfen Lehrkräfte freischalten und sehen Klassen
  const t = await teacher('Herr Test');
  const cls = await (await call('POST', '/api/classes', { cookie: t.cookie, body: { name: '10c' } })).json();
  await call('POST', `/api/join/${cls.code}/responses`, { body: { streaming: 60, scrolling: 0, videocalls: 0 } });
  const classes = (await (await call('GET', '/api/admin/classes', { key: keys[2] })).json()).classes;
  const mine = classes.find((c) => c.code === cls.code);
  assert.equal(mine.teacher, 'Herr Test');
  assert.equal(mine.responseCount, 1);
  assert.equal((await call('POST', `/api/admin/teachers/${t.id}/status`, { key: keys[1], body: { status: 'nonsense' } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/classes/${cls.code}`, { key: keys[2], body: { open: false } })).status, 200);
  assert.match(await (await call('GET', `/api/admin/classes/${cls.code}/export.csv`, { key: keys[2] })).text(), /10c/);

  const list = (await (await call('GET', '/api/admin/access', { key: MASTER })).json()).owners;
  assert.equal((await call('DELETE', `/api/admin/access/${list[0].id}`, { key: MASTER })).status, 200);
  assert.equal((await call('GET', '/api/admin/overview', { key: keys[0] })).status, 401);

  assert.equal((await call('DELETE', `/api/admin/teachers/${t.id}`, { key: MASTER })).status, 200);
  assert.equal((await call('GET', `/api/join/${cls.code}`)).status, 404);
  assert.equal((await fetch(base + '/admin/')).status, 200);
});

test('SMTP-Client gegen Fake-Server (inkl. AUTH, Umlaute, Punkt-Zeilen)', async () => {
  const got = { auth: '', from: '', to: '', data: '' };
  const fake = net.createServer((sock) => {
    let inData = false;
    let buf = '';
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; sock.write('250 queued\r\n'); } else got.data += line + '\n';
        } else if (/^EHLO/.test(line)) sock.write('250-fake\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH PLAIN/.test(line)) { got.auth = Buffer.from(line.slice(11), 'base64').toString(); sock.write('235 ok\r\n'); }
        else if (/^MAIL FROM/.test(line)) { got.from = line; sock.write('250 ok\r\n'); }
        else if (/^RCPT TO/.test(line)) { got.to = line; sock.write('250 ok\r\n'); }
        else if (line === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (line === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('500 ?\r\n');
      }
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const port = fake.address().port;
  try {
    await sendSmtp(
      { host: '127.0.0.1', port, secure: false, user: 'info@klimaimnetz.de', pass: 'geheim', from: 'klimaimnetz.de <no-reply@klimaimnetz.de>' },
      { to: 'lehrer@schule.test', subject: 'Bitte bestätige', text: 'Hallo Jürgen\r\n.\r\nZeile mit Punkt davor' },
    );
  } finally {
    fake.close();
  }
  assert.equal(got.auth, '\0info@klimaimnetz.de\0geheim');
  assert.equal(got.from, 'MAIL FROM:<no-reply@klimaimnetz.de>');
  assert.equal(got.to, 'RCPT TO:<lehrer@schule.test>');
  assert.match(got.data, /Subject: =\?UTF-8\?B\?/);
  assert.match(got.data, /Content-Transfer-Encoding: base64/);
  const body = got.data.split('\n\n')[1] ?? got.data.split('\n').slice(9).join('');
  assert.match(Buffer.from(body.replace(/\s/g, ''), 'base64').toString(), /Jürgen/);
  // Header-Injection wird neutralisiert
  const msg = buildMessage({ from: 'a@b.test', to: 'x@y.test\r\nBcc: spion@z.test', subject: 'Hi\r\nBcc: spion@z.test', text: 'x' });
  assert.ok(!/^Bcc:/m.test(msg));
});

test('Rate-Limit: Registrierung und Login werden gebremst', async () => {
  const config = { ...loadConfig({ SITE_ROOT: path.join(here, '..', '..'), ADMIN_TOKEN: MASTER }), dbFile: ':memory:' };
  const db2 = openDb(':memory:');
  const { server: s2 } = createApp(config, db2, createMailer(config, { log() {}, error() {} }));
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  const b2 = `http://127.0.0.1:${s2.address().port}`;
  const post = (u, body) => fetch(b2 + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await post('/api/auth/register', { email: `r${i}@x.test`, password: PW, name: 'Rate Test' })).status);
    assert.deepEqual(codes, [202, 202, 202, 202, 202, 429, 429]);
    const logins = [];
    for (let i = 0; i < 10; i++) logins.push((await post('/api/auth/login', { email: 'r0@x.test', password: 'falsch-falsch-falsch' })).status);
    assert.equal(logins[0], 401);
    assert.equal(logins[9], 429);
  } finally {
    s2.close();
    db2.close();
  }
});
