import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { createStore, computeStats, toCsv, HttpError } from './store.js';
import crypto from 'node:crypto';
import { createLimiter, normalizeCode, formatCode } from './security.js';
import { sendFile } from './static.js';
import { listVersions, archivePage } from './versions.js';
import { CATEGORIES, FACTORS, MAX_MINUTES, MAX_OWNERS } from './config.js';

const MAX_BODY = 8 * 1024;

export function createApp(config, db) {
  const store = createStore(db);
  const limit = createLimiter();

  const clientIp = (req) => {
    if (config.trustProxy) {
      const xf = req.headers['x-forwarded-for'];
      if (xf) return String(xf).split(',').pop().trim();
    }
    return req.socket.remoteAddress || 'unknown';
  };

  function json(res, status, data, extra = {}) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      ...extra,
    });
    res.end(body);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE') return resolve({});
      const type = String(req.headers['content-type'] || '');
      if (!type.toLowerCase().startsWith('application/json')) return reject(new HttpError(415, 'Content-Type muss application/json sein.'));
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new HttpError(413, 'Anfrage zu groß.'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (!size) return resolve({});
        try {
          const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (v === null || typeof v !== 'object' || Array.isArray(v)) throw 0;
          resolve(v);
        } catch {
          reject(new HttpError(400, 'Ungültiges JSON.'));
        }
      });
      req.on('error', reject);
    });
  }

  function teacherAuth(req) {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
    const t = m && store.teacherFromKey(m[1]);
    if (!t) throw new HttpError(401, 'Lehrkräfte-Schlüssel fehlt oder ist ungültig.');
    return t;
  }

  // Verwaltung: Hauptschlüssel (ADMIN_TOKEN) oder einer der 3 Inhaber-Zugänge
  const masterOk = (given) => {
    const t = config.adminToken;
    if (!t || t.length < 12 || typeof given !== 'string') return false;
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(t).digest();
    return crypto.timingSafeEqual(a, b);
  };
  function adminAuth(req) {
    if (!config.adminToken || config.adminToken.length < 12) {
      throw new HttpError(503, 'Die Verwaltung ist abgeschaltet. Setze auf dem Server die Variable ADMIN_TOKEN (mindestens 12 Zeichen).');
    }
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
    const key = m && m[1];
    if (key && masterOk(key)) return { role: 'master', name: 'Hauptschlüssel' };
    const a = key && store.adminFromKey(key);
    if (!a) throw new HttpError(401, 'Verwaltungs-Schlüssel fehlt oder ist ungültig.');
    return { role: 'owner', name: a.name };
  }

  const throttle = (bucket, req, max, windowMs) => {
    const retry = limit(bucket, clientIp(req), max, windowMs);
    if (retry) {
      const e = new HttpError(429, 'Zu viele Anfragen. Bitte warte einen Moment.');
      e.retryAfter = retry;
      throw e;
    }
  };

  const codeParam = (raw) => {
    const code = normalizeCode(raw);
    if (!code) throw new HttpError(404, 'Diesen Klassen-Code gibt es nicht.');
    return code;
  };

  const classDetail = (c) => {
    const responses = store.responses(c);
    return {
      class: { code: c.code, displayCode: formatCode(c.code), name: c.name, open: !!c.is_open, createdAt: c.created_at },
      stats: computeStats(responses),
      responses,
    };
  };

  /** @returns {Promise<boolean>} true, wenn die Anfrage bearbeitet wurde */
  async function api(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // ohne "api"
    const method = req.method;
    const [a, b, c, d] = parts;

    // --- Öffentlich: Schüler:innen ---
    if (a === 'config' && !b && method === 'GET') {
      return json(res, 200, { categories: CATEGORIES, factorsGPerHour: FACTORS, maxMinutes: MAX_MINUTES }), true;
    }
    if (a === 'join' && b) {
      throttle('join', req, 60, 60_000);
      const code = codeParam(b);
      const cls = store.publicClass(code);
      if (!c && method === 'GET') return json(res, 200, { name: cls.name, open: !!cls.is_open }), true;
      if (c === 'responses' && !d && method === 'POST') {
        throttle('submit', req, 20, 60_000);
        const body = await readJson(req);
        return json(res, 201, store.submit(cls, body)), true;
      }
    }

    // --- Verwaltung (Inhaber) ---
    if (a === 'admin') {
      throttle('admin', req, 60, 60_000);
      const who = adminAuth(req);
      if (b === 'overview' && !c && method === 'GET') return json(res, 200, { role: who.role, name: who.name, ...store.overview() }), true;
      if (b === 'teachers' && !d) {
        if (!c && method === 'GET') return json(res, 200, { teachers: store.allTeachers() }), true;
        if (!c && method === 'POST') {
          const body = await readJson(req);
          return json(res, 201, { key: store.createTeacher(body.name) }), true;
        }
        if (c && method === 'DELETE') return store.deleteTeacher(Number(c)), json(res, 200, { deleted: true }), true;
      }
      if (b === 'classes') {
        if (!c && method === 'GET') return json(res, 200, { classes: store.allClasses().map((x) => ({ ...x, displayCode: formatCode(x.code) })) }), true;
        if (c) {
          const cls = store.publicClass(normalizeCode(c));
          if (!d && method === 'GET') return json(res, 200, classDetail(cls)), true;
          if (!d && method === 'PATCH') {
            const body = await readJson(req);
            store.updateClass(cls, body);
            return json(res, 200, classDetail(store.publicClass(cls.code))), true;
          }
          if (!d && method === 'DELETE') return store.deleteClass(cls), json(res, 200, { deleted: true }), true;
          if (d === 'responses' && method === 'DELETE') return json(res, 200, { deleted: store.clearResponses(cls) }), true;
          if (d === 'export.csv' && method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="klasse-${cls.code}.csv"`, 'Cache-Control': 'no-store' });
            return res.end(toCsv(cls, store.responses(cls))), true;
          }
        }
      }
      if (b === 'access') {
        if (who.role !== 'master') throw new HttpError(403, 'Zugänge verwalten kann nur der Hauptschlüssel.');
        if (!c && method === 'GET') return json(res, 200, { max: MAX_OWNERS, owners: store.listOwners() }), true;
        if (!c && method === 'POST') {
          const body = await readJson(req);
          return json(res, 201, { key: store.createOwner(body.name) }), true;
        }
        if (c && method === 'DELETE') return store.deleteOwner(Number(c)), json(res, 200, { deleted: true }), true;
      }
      return false;
    }

    // --- Lehrkräfte ---
    if (a === 'teachers' && !b && method === 'POST') {
      throttle('teacher-create', req, 5, 3600_000);
      if (config.adminToken && req.headers['x-admin-token'] !== config.adminToken) {
        throw new HttpError(403, 'Für das Anlegen eines Schlüssels wird ein Admin-Token benötigt.');
      }
      const body = await readJson(req);
      return json(res, 201, { key: store.createTeacher(body.name) }), true;
    }

    if (a === 'me' && !b && method === 'GET') {
      throttle('auth', req, 120, 60_000);
      const t = teacherAuth(req);
      return json(res, 200, { name: t.name, classes: store.listClasses(t).map((x) => ({ ...x, displayCode: formatCode(x.code) })) }), true;
    }

    if (a === 'classes') {
      throttle('auth', req, 120, 60_000);
      const t = teacherAuth(req);
      if (!b && method === 'POST') {
        const body = await readJson(req);
        const cls = store.createClass(t, body.name);
        return json(res, 201, { ...cls, displayCode: formatCode(cls.code) }), true;
      }
      if (b) {
        const cls = store.ownedClass(t, normalizeCode(b));
        if (!c && method === 'GET') return json(res, 200, classDetail(cls)), true;
        if (!c && method === 'PATCH') {
          const body = await readJson(req);
          store.updateClass(cls, body);
          return json(res, 200, classDetail(store.ownedClass(t, cls.code))), true;
        }
        if (!c && method === 'DELETE') return store.deleteClass(cls), json(res, 200, { deleted: true }), true;
        if (c === 'export.csv' && method === 'GET') {
          const csv = toCsv(cls, store.responses(cls));
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="klasse-${cls.code}.csv"`,
            'Cache-Control': 'no-store',
          });
          return res.end(csv), true;
        }
        if (c === 'responses' && !d && method === 'DELETE') return json(res, 200, { deleted: store.clearResponses(cls) }), true;
        if (c === 'responses' && d && method === 'DELETE') return store.deleteResponse(cls, Number(d)), json(res, 200, { deleted: 1 }), true;
      }
    }
    return false;
  }

  const SECURITY = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  const DASH_CSP =
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

  async function handler(req, res) {
    for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const head = req.method === 'HEAD';

    try {
      if (p === '/api' || p.startsWith('/api/')) {
        if (!(await api(req, res, url))) json(res, 404, { error: 'Nicht gefunden.' });
        return;
      }
      if (req.method !== 'GET' && !head) {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        return res.end();
      }

      if (p === '/healthz') return json(res, 200, { ok: true });

      if (p === '/dashboard') {
        res.writeHead(301, { Location: '/dashboard/' });
        return res.end();
      }
      if (p.startsWith('/dashboard/')) {
        const rel = p.slice('/dashboard/'.length) || 'index.html';
        const dashDir = path.join(config.publicDir, 'dashboard');
        const headers = { 'Content-Security-Policy': DASH_CSP, 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex' };
        if (sendFile(res, dashDir, rel, { head, headers })) return;
      }

      if (p === '/admin') {
        res.writeHead(301, { Location: '/admin/' });
        return res.end();
      }
      if (p.startsWith('/admin/')) {
        const rel = p.slice('/admin/'.length) || 'index.html';
        const headers = { 'Content-Security-Policy': DASH_CSP, 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex' };
        if (sendFile(res, path.join(config.publicDir, 'admin'), rel, { head, headers })) return;
      }

      if (p === '/versions') {
        res.writeHead(301, { Location: '/versions/' });
        return res.end();
      }
      if (p === '/versions/') {
        const html = archivePage(config.versionsDir, listVersions(config.versionsDir));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(head ? undefined : html);
      }
      if (p.startsWith('/versions/')) {
        let rel = p.slice('/versions/'.length);
        if (/^v[^/]*\/$/.test(rel)) rel += 'index.html';
        if (sendFile(res, config.versionsDir, rel, { head, headers: { 'Cache-Control': 'no-cache' } })) return;
      }

      if (p.startsWith('/.well-known/')) {
        if (sendFile(res, path.join(config.siteRoot, '.well-known'), p.slice('/.well-known/'.length), { head, fallbackType: 'text/plain; charset=utf-8' })) return;
      }

      if (p === '/' || p === '/index.html') {
        const latest = listVersions(config.versionsDir)[0];
        if (!latest) {
          res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '60' });
          return res.end('<!doctype html><html lang="de"><meta charset="utf-8"><title>Klima im Netz</title><p>Die Website ist gerade nicht verfügbar. Bitte versuche es in einer Minute erneut.</p></html>');
        }
        const file = path.join(config.versionsDir, latest.name, 'index.html');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store, max-age=0',
          'X-Klima-Version': latest.name,
        });
        return head ? res.end() : fs.createReadStream(file).pipe(res);
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Nicht gefunden');
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err instanceof HttpError) {
        const extra = err.retryAfter ? { 'Retry-After': String(err.retryAfter) } : {};
        return json(res, err.status, { error: err.message }, extra);
      }
      console.error(err);
      json(res, 500, { error: 'Interner Fehler.' });
    }
  }

  const server = http.createServer(handler);
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return { server, store };
}
