import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { computeStats } from '../src/store.js';
import { normalizeCode } from '../src/security.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let server, base, db;

const MASTER = 'haupt-schluessel-123456';
before(async () => {
  const config = { ...loadConfig({ SITE_ROOT: path.join(here, '..', '..'), ADMIN_TOKEN: MASTER }), dbFile: ':memory:' };
  db = openDb(':memory:');
  ({ server } = createApp(config, db));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  db.close();
});

const call = (method, url, { body, key, headers = {} } = {}) =>
  fetch(base + url, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

test('Code-Normalisierung', () => {
  assert.equal(normalizeCode('k7m-4pq'), 'K7M4PQ');
  assert.equal(normalizeCode(' k7m 4pq '), 'K7M4PQ');
  assert.equal(normalizeCode('K7M-4P0'), null); // 0 ist nicht erlaubt
  assert.equal(normalizeCode('abc'), null);
});

test('kompletter Ablauf: Lehrkraft, Klasse, Antworten, Auswertung', async () => {
  const t = await (await call('POST', '/api/teachers', { body: { name: 'Frau Muster' }, headers: { 'X-Admin-Token': MASTER } })).json();
  assert.match(t.key, /^lk_/);

  const created = await call('POST', '/api/classes', { key: t.key, body: { name: '  8b   Biologie ' } });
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

  const detail = await (await call('GET', `/api/classes/${cls.code}`, { key: t.key })).json();
  assert.equal(detail.stats.count, 2);
  assert.equal(detail.responses.length, 2);
  assert.equal(detail.responses[0].co2G, 75);
  assert.equal(detail.stats.totalCo2G.max, 75);
  assert.ok(!JSON.stringify(detail).includes(a.receipt), 'Beleg darf nie an die Lehrkraft gehen');

  const csv = await (await call('GET', `/api/classes/${cls.code}/export.csv`, { key: t.key })).text();
  assert.match(csv, /Streaming/);
  assert.equal(csv.trim().split('\r\n').length, 3);

  await call('PATCH', `/api/classes/${cls.code}`, { key: t.key, body: { open: false } });
  const closed = await call('POST', `/api/join/${cls.code}/responses`, { body: { streaming: 1, scrolling: 1, videocalls: 1 } });
  assert.equal(closed.status, 403);

  const del = await call('DELETE', `/api/classes/${cls.code}/responses/${detail.responses[0].id}`, { key: t.key });
  assert.equal(del.status, 200);
  const clr = await (await call('DELETE', `/api/classes/${cls.code}/responses`, { key: t.key })).json();
  assert.equal(clr.deleted, 1);

  const list = await (await call('GET', '/api/me', { key: t.key })).json();
  assert.equal(list.classes.length, 1);
  assert.equal((await call('DELETE', `/api/classes/${cls.code}`, { key: t.key })).status, 200);
  assert.equal((await call('GET', `/api/join/${cls.code}`)).status, 404);
});

test('Validierung und Berechtigungen', async () => {
  const adm = { 'X-Admin-Token': MASTER };
  const t1 = await (await call('POST', '/api/teachers', { body: {}, headers: adm })).json();
  const t2 = await (await call('POST', '/api/teachers', { body: {}, headers: adm })).json();
  const cls = await (await call('POST', '/api/classes', { key: t1.key, body: { name: 'X' } })).json();

  for (const bad of [{ streaming: -1, scrolling: 0, videocalls: 0 }, { streaming: 721, scrolling: 0, videocalls: 0 }, { streaming: 1.5, scrolling: 0, videocalls: 0 }, { streaming: '5', scrolling: 0, videocalls: 0 }, { scrolling: 0, videocalls: 0 }]) {
    assert.equal((await call('POST', `/api/join/${cls.code}/responses`, { body: bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('GET', `/api/classes/${cls.code}`)).status, 401);
  assert.equal((await call('GET', `/api/classes/${cls.code}`, { key: 'lk_falsch_falsch_falsch_falsch' })).status, 401);
  assert.equal((await call('GET', `/api/classes/${cls.code}`, { key: t2.key })).status, 404);
  assert.equal((await call('DELETE', `/api/classes/${cls.code}`, { key: t2.key })).status, 404);
  assert.equal((await call('POST', '/api/classes', { key: t1.key, body: { name: '' } })).status, 400);
  const r = await fetch(`${base}/api/join/${cls.code}/responses`, { method: 'POST', body: 'x' });
  assert.equal(r.status, 415);
});

test('Auswertung', () => {
  const s = computeStats([
    { streaming: 60, scrolling: 0, videocalls: 0, co2G: 60 },
    { streaming: 0, scrolling: 60, videocalls: 0, co2G: 15 },
    { streaming: 0, scrolling: 0, videocalls: 60, co2G: 40 },
  ]);
  assert.equal(s.count, 3);
  assert.equal(s.totalCo2G.median, 40);
  assert.equal(s.histogram.reduce((n, b) => n + b.count, 0), 3);
  assert.equal(s.biggest, 'streaming');
  assert.equal(computeStats([]).count, 0);
});

test('Website, Versionsarchiv und altes System', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('x-klima-version'), /^v\d+\.\d+\.\d+/);
  assert.match(await home.text(), /klimaimnetz/);
  const archive = await (await fetch(base + '/versions/')).text();
  assert.match(archive, /v0\.8\.0/);
  assert.equal((await fetch(base + '/versions/v0.8.0/index.html')).status, 200);
  assert.equal((await fetch(base + '/versions/v0.5.0/v0.5.0.html')).status, 200);
  assert.equal((await fetch(base + '/versions/%2e%2e/server/package.json')).status, 404);
  assert.equal((await fetch(base + '/.well-known/acme-challenge/.htaccess')).status, 404);
  assert.equal((await fetch(base + '/dashboard/')).status, 200);
});

test('Verwaltung: Hauptschlüssel, 3 Inhaber-Zugänge, Rechte', async () => {
  // Lehrkräfte-Anlage ohne Token ist gesperrt
  assert.equal((await call('POST', '/api/teachers', { body: {} })).status, 403);
  assert.equal((await call('GET', '/api/admin/overview')).status, 401);
  assert.equal((await call('GET', '/api/admin/overview', { key: 'falscher-schluessel-123456' })).status, 401);

  const ov = await (await call('GET', '/api/admin/overview', { key: MASTER })).json();
  assert.equal(ov.role, 'master');

  // 3 Zugänge anlegen, der vierte wird abgelehnt
  const keys = [];
  for (const n of ['Anna', 'Ben', 'Cem']) {
    const r = await call('POST', '/api/admin/access', { key: MASTER, body: { name: n } });
    assert.equal(r.status, 201);
    keys.push((await r.json()).key);
  }
  assert.equal((await call('POST', '/api/admin/access', { key: MASTER, body: { name: 'Dora' } })).status, 400);

  // Inhaber sehen alles, verwalten aber keine Zugänge
  const o = await (await call('GET', '/api/admin/overview', { key: keys[0] })).json();
  assert.equal(o.role, 'owner');
  assert.equal(o.name, 'Anna');
  assert.equal((await call('GET', '/api/admin/access', { key: keys[0] })).status, 403);
  assert.equal((await call('POST', '/api/admin/access', { key: keys[0], body: { name: 'X' } })).status, 403);

  // Lehrkraft einladen, Klasse anlegen, in der Verwaltung sichtbar
  const t = await (await call('POST', '/api/admin/teachers', { key: keys[1], body: { name: 'Herr Test' } })).json();
  const cls = await (await call('POST', '/api/classes', { key: t.key, body: { name: '10c' } })).json();
  await call('POST', `/api/join/${cls.code}/responses`, { body: { streaming: 60, scrolling: 0, videocalls: 0 } });
  const classes = (await (await call('GET', '/api/admin/classes', { key: keys[2] })).json()).classes;
  const mine = classes.find((c) => c.code === cls.code);
  assert.equal(mine.teacher, 'Herr Test');
  assert.equal(mine.responseCount, 1);
  const teachers = (await (await call('GET', '/api/admin/teachers', { key: keys[2] })).json()).teachers;
  assert.ok(teachers.some((x) => x.name === 'Herr Test' && x.responses === 1));
  assert.equal((await call('PATCH', `/api/admin/classes/${cls.code}`, { key: keys[2], body: { open: false } })).status, 200);
  assert.match(await (await call('GET', `/api/admin/classes/${cls.code}/export.csv`, { key: keys[2] })).text(), /10c/);

  // Zugang entfernen: Schlüssel gilt sofort nicht mehr
  const list = (await (await call('GET', '/api/admin/access', { key: MASTER })).json()).owners;
  assert.equal(list.length, 3);
  assert.equal((await call('DELETE', `/api/admin/access/${list[0].id}`, { key: MASTER })).status, 200);
  assert.equal((await call('GET', '/api/admin/overview', { key: keys[0] })).status, 401);

  // Lehrkraft löschen entfernt Klassen und Antworten
  const tid = teachers.find((x) => x.name === 'Herr Test').id;
  assert.equal((await call('DELETE', `/api/admin/teachers/${tid}`, { key: MASTER })).status, 200);
  assert.equal((await call('GET', `/api/join/${cls.code}`)).status, 404);

  // Statische Seite
  assert.equal((await fetch(base + '/admin/')).status, 200);
  assert.equal((await fetch(base + '/admin/admin.js')).status, 200);
});
