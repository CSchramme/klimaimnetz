import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { createStore, computeStats, toCsv, rowsToCsv, HttpError } from './store.js';
import { createMailer, mails } from './mail.js';
import crypto from 'node:crypto';
import { createLimiter, normalizeCode, formatCode } from './security.js';
import { sendFile } from './static.js';
import { listVersions, archivePage } from './versions.js';
import { CATEGORIES, FACTORS, MAX_MINUTES, MAX_OWNERS } from './config.js';

const MAX_BODY = 8 * 1024;

export function createApp(config, db, mailer = createMailer(config)) {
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

  const COOKIE = 'kin_session';
  const SESSION_DAYS = 14;
  const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split(/=(.*)/s).slice(0, 2)).filter(([k]) => k));
  const isHttps = (req) => !!req.socket.encrypted || (config.trustProxy && req.headers['x-forwarded-proto'] === 'https');
  const sessionCookie = (req, value, maxAgeSec) =>
    `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${isHttps(req) ? '; Secure' : ''}`;

  /** Schutz vor fremden Seiten: Bei schreibenden Anfragen muss der Origin zur Seite passen. */
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return;
    const host = (config.trustProxy && req.headers['x-forwarded-host']) || req.headers.host;
    let ok = false;
    try { ok = new URL(origin).host === host; } catch {}
    if (!ok) throw new HttpError(403, 'Anfrage von einer fremden Seite abgelehnt.');
  }

  function teacherAuth(req) {
    if (req.method !== 'GET' && req.method !== 'HEAD') sameOrigin(req);
    const t = store.teacherFromSession(cookies(req)[COOKIE]);
    if (!t) throw new HttpError(401, 'Bitte melde dich an.');
    return t;
  }

  const link = (hash) => `${config.baseUrl}${hash}`;

  // Verwaltung: Inhaber-Konto (E-Mail + Passwort) oder der Hauptschlüssel (ADMIN_TOKEN).
  // Der Hauptschlüssel legt die Inhaber an. Inhaber sind zugleich Lehrkräfte.
  const masterOk = (given) => {
    const t = config.adminToken;
    if (!t || t.length < 12 || typeof given !== 'string') return false;
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(t).digest();
    return crypto.timingSafeEqual(a, b);
  };
  function adminAuth(req) {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
    if (m && masterOk(m[1])) return { role: 'master', name: 'Hauptschlüssel', teacher: null };
    if (req.method !== 'GET' && req.method !== 'HEAD') sameOrigin(req);
    const t = store.teacherFromSession(cookies(req)[COOKIE]);
    if (t) {
      if (t.role !== 'owner') throw new HttpError(403, 'Dieses Konto hat keinen Zugang zur Verwaltung.');
      return { role: 'owner', name: t.name, teacher: t };
    }
    if (!config.adminToken && !store.listOwners().length) {
      throw new HttpError(503, 'Die Verwaltung ist noch nicht eingerichtet. Setze auf dem Server die Variable ADMIN_TOKEN (mindestens 12 Zeichen) und lege damit den ersten Inhaber an.');
    }
    throw new HttpError(401, 'Bitte melde dich an.');
  }

  const throttle = (bucket, reqOrKey, max, windowMs, isKey = false) => {
    if (!config.rateLimits) return;
    const retry = limit(bucket, isKey ? reqOrKey : clientIp(reqOrKey), max, windowMs);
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
      if (b === 'overview' && !c && method === 'GET') return json(res, 200, { role: who.role, name: who.name, teacherId: who.teacher?.id ?? null, ...store.overview() }), true;
      if (b === 'teachers' && !d) {
        if (!c && method === 'GET') return json(res, 200, { teachers: store.allTeachers() }), true;
        if (c && method === 'DELETE') {
          const t = store.teacherById(Number(c));
          store.deleteTeacher(Number(c));
          store.audit(who.name, 'Lehrkraft gelöscht', t?.name);
          return json(res, 200, { deleted: true }), true;
        }
      }
      if (b === 'audit' && !c && method === 'GET') return json(res, 200, { entries: store.auditLog(200) }), true;
      if (b === 'teachers' && c && d === 'status' && method === 'POST') {
        const body = await readJson(req);
        const { teacher, newlyApproved } = store.setTeacherStatus(Number(c), body.status);
        store.audit(who.name, `Status: ${body.status}`, teacher.name);
        if (newlyApproved && teacher.email) mailer.queue({ to: teacher.email, ...mails.approved({ name: teacher.name, link: link('/dashboard/') }) });
        return json(res, 200, { status: teacher.status }), true;
      }
      if (b === 'newsletter.csv' && !c && method === 'GET') {
        const rows = [['Name', 'E-Mail', 'Angemeldet am'], ...store.newsletterList().map((r) => [r.name, r.email, r.newsletter_at])];
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="newsletter.csv"', 'Cache-Control': 'no-store' });
        return res.end(rowsToCsv(rows)), true;
      }
      if (b === 'classes') {
        if (!c && method === 'GET') return json(res, 200, { classes: store.allClasses().map((x) => ({ ...x, displayCode: formatCode(x.code) })) }), true;
        if (c) {
          const cls = store.publicClass(normalizeCode(c));
          if (!d && method === 'GET') return json(res, 200, classDetail(cls)), true;
          if (!d && method === 'PATCH') {
            const body = await readJson(req);
            store.updateClass(cls, body);
            store.audit(who.name, 'Klasse geändert', cls.name);
            return json(res, 200, classDetail(store.publicClass(cls.code))), true;
          }
          if (!d && method === 'DELETE') return store.deleteClass(cls), store.audit(who.name, 'Klasse gelöscht', cls.name), json(res, 200, { deleted: true }), true;
          if (d === 'responses' && method === 'DELETE') return store.audit(who.name, 'Antworten gelöscht', cls.name), json(res, 200, { deleted: store.clearResponses(cls) }), true;
          if (d === 'export.csv' && method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="klasse-${cls.code}.csv"`, 'Cache-Control': 'no-store' });
            return res.end(toCsv(cls, store.responses(cls))), true;
          }
        }
      }
      if (b === 'teachers-approved' && !c && method === 'GET') return json(res, 200, { teachers: store.approvedTeachers() }), true;
      if (b === 'classes' && !c && method === 'POST') {
        const body = await readJson(req);
        const owner = body.teacherId !== undefined ? Number(body.teacherId) : who.teacher?.id;
        if (!Number.isInteger(owner)) throw new HttpError(400, 'Bitte wähle eine Lehrkraft aus. Mit dem Hauptschlüssel gibt es kein eigenes Lehrkräfte-Konto.');
        const cls = store.createClassFor(owner, body.name);
        store.audit(who.name, 'Klasse angelegt', cls.name);
        return json(res, 201, { ...cls, displayCode: formatCode(cls.code) }), true;
      }
      if (b === 'access') {
        if (who.role !== 'master') throw new HttpError(403, 'Inhaber verwalten kann nur der Hauptschlüssel.');
        if (!c && method === 'GET') return json(res, 200, { max: MAX_OWNERS, owners: store.listOwners() }), true;
        if (!c && method === 'POST') {
          const body = await readJson(req);
          const { teacher, promoted } = store.createOwner(body);
          store.audit(who.name, promoted ? 'Lehrkraft zum Inhaber gemacht' : 'Inhaber eingeladen', teacher.name);
          const adminLink = link('/admin/');
          if (promoted) {
            mailer.queue({ to: teacher.email, ...mails.promotedOwner({ name: teacher.name, adminLink }) });
            return json(res, 201, { promoted: true }), true;
          }
          // Einladung: Passwort über einen 72-Stunden-Link festlegen. Der Link wird auch angezeigt, falls Mails nicht ankommen.
          const token = store.createEmailToken(teacher.id, 'reset', 72 * 3600_000);
          const setupLink = link(`/dashboard/#/reset/${token}`);
          mailer.queue({ to: teacher.email, ...mails.inviteOwner({ name: teacher.name, link: setupLink, adminLink }) });
          return json(res, 201, { promoted: false, setupLink }), true;
        }
        if (c && method === 'DELETE') return store.removeOwner(Number(c)), store.audit(who.name, 'Inhaber-Rolle entfernt', `Konto ${c}`), json(res, 200, { deleted: true }), true;
      }
      return false;
    }

    // --- Konten der Lehrkräfte ---
    if (a === 'auth') {
      const generic = { message: 'Wir haben dir eine E-Mail geschickt. Schau auch im Spam-Ordner nach.' };

      if (b === 'register' && method === 'POST') {
        throttle('register', req, 5, 3600_000);
        const body = await readJson(req);
        if (body.website) return json(res, 202, generic), true; // Honigtopf-Feld für Bots
        const r = await store.register(body);
        const t = r.teacher ?? r.existing;
        if (r.teacher || t.status === 'pending_email') {
          const token = store.createEmailToken(t.id, 'verify', 48 * 3600_000);
          mailer.queue({ to: t.email, ...mails.verify({ name: t.name, link: link(`/dashboard/#/verify/${token}`), newsletter: !!t.newsletter }) });
        } else {
          mailer.queue({ to: t.email, ...mails.alreadyRegistered({ link: link('/dashboard/') }) });
        }
        return json(res, 202, generic), true;
      }

      if (b === 'verify' && method === 'POST') {
        throttle('verify', req, 20, 3600_000);
        const body = await readJson(req);
        const r = store.verifyEmail(body.token);
        if (!r) throw new HttpError(400, 'Der Bestätigungslink ist abgelaufen oder wurde schon benutzt. Melde dich an oder registriere dich neu.');
        if (r.becamePending) {
          for (const to of config.notifyEmails) mailer.queue({ to, ...mails.newTeacher({ name: r.teacher.name, email: r.teacher.email, link: link('/admin/') }) });
        }
        return json(res, 200, { status: r.teacher.status }), true;
      }

      if (b === 'login' && method === 'POST') {
        throttle('login', req, 30, 15 * 60_000);
        const body = await readJson(req);
        throttle('login-mail', String(body.email ?? '').toLowerCase().slice(0, 120), 8, 15 * 60_000, true);
        const t = await store.checkLogin(body.email, body.password);
        if (!t) throw new HttpError(401, 'E-Mail oder Passwort stimmt nicht.');
        if (t.status === 'pending_email') throw new HttpError(403, 'Bitte bestätige zuerst deine E-Mail-Adresse. Den Link haben wir dir geschickt.', 'pending_email');
        if (t.status === 'pending_approval') throw new HttpError(403, 'Deine E-Mail-Adresse ist bestätigt. Wir schalten dein Konto frei, sobald wir es geprüft haben. Du bekommst dann eine E-Mail.', 'pending_approval');
        if (t.status !== 'approved') throw new HttpError(403, 'Dieses Konto ist gesperrt.', 'blocked');
        const token = store.createSession(t.id, SESSION_DAYS * 86400_000);
        res.setHeader('Set-Cookie', sessionCookie(req, token, SESSION_DAYS * 86400));
        return json(res, 200, store.accountView(t)), true;
      }

      if (b === 'logout' && method === 'POST') {
        sameOrigin(req);
        store.deleteSession(cookies(req)[COOKIE]);
        res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
        return json(res, 200, { ok: true }), true;
      }

      if (b === 'me' && !c) {
        throttle('auth', req, 120, 60_000);
        const t = teacherAuth(req);
        if (method === 'GET') return json(res, 200, store.accountView(t)), true;
        if (method === 'PATCH') return json(res, 200, store.updateAccount(t, await readJson(req))), true;
      }

      if (b === 'forgot' && method === 'POST') {
        throttle('forgot', req, 5, 3600_000);
        const body = await readJson(req);
        const t = store.teacherByEmail(body.email);
        if (t && t.email_verified_at && t.status !== 'blocked') {
          const token = store.createEmailToken(t.id, 'reset', 3600_000);
          mailer.queue({ to: t.email, ...mails.reset({ name: t.name, link: link(`/dashboard/#/reset/${token}`) }) });
        }
        return json(res, 202, { message: 'Wenn es zu dieser Adresse ein Konto gibt, haben wir eine E-Mail geschickt.' }), true;
      }

      if (b === 'reset' && method === 'POST') {
        throttle('reset', req, 10, 3600_000);
        const body = await readJson(req);
        if (typeof body.password !== 'string' || body.password.length < 10 || body.password.length > 200) {
          throw new HttpError(400, 'Das Passwort braucht mindestens 10 Zeichen.');
        }
        const t = store.consumeEmailToken(body.token, 'reset');
        if (!t) throw new HttpError(400, 'Der Link ist abgelaufen oder wurde schon benutzt. Fordere einen neuen an.');
        await store.setPassword(t.id, body.password);
        return json(res, 200, { ok: true }), true;
      }
      return false;
    }

    if (a === 'me' && !b && method === 'GET') {
      throttle('auth', req, 120, 60_000);
      const t = teacherAuth(req);
      return json(res, 200, { name: t.name, role: t.role, classes: store.listClasses(t).map((x) => ({ ...x, displayCode: formatCode(x.code) })) }), true;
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

      if (p === '/healthz') {
        try { store.overview(); } catch { return json(res, 503, { ok: false }); }
        return json(res, 200, { ok: true });
      }

      if (p.startsWith('/assets/')) {
        const headers = { 'Content-Security-Policy': DASH_CSP, 'Cache-Control': 'no-cache' };
        if (sendFile(res, path.join(config.publicDir, 'shared'), p.slice('/assets/'.length), { head, headers })) return;
      }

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
        return json(res, err.status, { error: err.message, ...(err.code ? { code: err.code } : {}) }, extra);
      }
      console.error(err);
      json(res, 500, { error: 'Interner Fehler.' });
    }
  }

  const server = http.createServer(handler);
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return { server, store, mailer };
}
