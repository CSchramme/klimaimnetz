import { CATEGORIES, FACTORS, MAX_MINUTES, MAX_OWNERS } from './config.js';
import { generateClassCode, generateKey, generateReceipt, sha256, hashPassword, verifyPassword, newToken } from './security.js';

const now = () => new Date().toISOString();

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

export function rowsToCsv(rows) {
  const esc = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // CSV-Injection in Excel verhindern
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\uFEFF' + rows.map((r) => r.map(esc).join(';')).join('\r\n') + '\r\n';
}

export function validateAnswers(body) {
  const out = {};
  for (const cat of CATEGORIES) {
    const v = body?.[cat];
    if (!Number.isInteger(v) || v < 0 || v > MAX_MINUTES) {
      throw new HttpError(400, `"${cat}" muss eine ganze Zahl von 0 bis ${MAX_MINUTES} (Minuten pro Tag) sein.`);
    }
    out[cat] = v;
  }
  return out;
}

export const co2Grams = (a) =>
  CATEGORIES.reduce((sum, cat) => sum + (a[cat] * FACTORS[cat]) / 60, 0);

const round1 = (n) => Math.round(n * 10) / 10;

export function createStore(db) {
  const q = {
    insertAudit: db.prepare('INSERT INTO audit_log (at, actor, action, target) VALUES (?, ?, ?, ?)'),
    listAudit: db.prepare('SELECT at, actor, action, target FROM audit_log ORDER BY id DESC LIMIT ?'),
    purgeAudit: db.prepare('DELETE FROM audit_log WHERE at < ?'),
    teacherByHash: db.prepare('SELECT * FROM teachers WHERE key_hash = ?'),
    teacherById: db.prepare('SELECT * FROM teachers WHERE id = ?'),
    teacherByEmail: db.prepare('SELECT * FROM teachers WHERE email = ?'),
    insertAccount: db.prepare(
      `INSERT INTO teachers (key_hash, name, email, password_hash, status, newsletter, newsletter_at, created_at)
       VALUES (?, ?, ?, ?, 'pending_email', ?, ?, ?)`),
    setStatus: db.prepare('UPDATE teachers SET status = ?, approved_at = ? WHERE id = ?'),
    setVerified: db.prepare("UPDATE teachers SET email_verified_at = ?, status = CASE WHEN status = 'pending_email' THEN 'pending_approval' ELSE status END WHERE id = ?"),
    setPassword: db.prepare('UPDATE teachers SET password_hash = ? WHERE id = ?'),
    setNewsletter: db.prepare('UPDATE teachers SET newsletter = ?, newsletter_at = ? WHERE id = ?'),
    setName: db.prepare('UPDATE teachers SET name = ? WHERE id = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, teacher_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    sessionTeacher: db.prepare(
      `SELECT t.* FROM sessions s JOIN teachers t ON t.id = s.teacher_id WHERE s.token_hash = ? AND s.expires_at > ?`),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    deleteSessionsOf: db.prepare('DELETE FROM sessions WHERE teacher_id = ?'),
    insertToken: db.prepare('INSERT INTO email_tokens (token_hash, teacher_id, purpose, expires_at) VALUES (?, ?, ?, ?)'),
    deleteTokensOf: db.prepare('DELETE FROM email_tokens WHERE teacher_id = ? AND purpose = ?'),
    tokenByHash: db.prepare('SELECT * FROM email_tokens WHERE token_hash = ? AND purpose = ? AND expires_at > ?'),
    deleteToken: db.prepare('DELETE FROM email_tokens WHERE token_hash = ?'),
    newsletterList: db.prepare(
      "SELECT name, email, newsletter_at FROM teachers WHERE newsletter = 1 AND email_verified_at IS NOT NULL AND status != 'blocked' ORDER BY id"),
    pendingCount: db.prepare("SELECT COUNT(*) AS n FROM teachers WHERE status = 'pending_approval'"),
    purgeAccounts: db.prepare("DELETE FROM teachers WHERE status = 'pending_email' AND created_at < ?"),
    purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
    purgeTokens: db.prepare('DELETE FROM email_tokens WHERE expires_at < ?'),
    classByCode: db.prepare('SELECT * FROM classes WHERE code = ?'),
    insertClass: db.prepare('INSERT INTO classes (code, name, teacher_id, is_open, created_at) VALUES (?, ?, ?, 1, ?)'),
    classesOfTeacher: db.prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM responses r WHERE r.class_id = c.id) AS response_count
       FROM classes c WHERE c.teacher_id = ? ORDER BY c.created_at DESC, c.id DESC`),
    updateClass: db.prepare('UPDATE classes SET name = ?, is_open = ? WHERE id = ?'),
    deleteClass: db.prepare('DELETE FROM classes WHERE id = ?'),
    responsesOfClass: db.prepare(
      'SELECT id, streaming, scrolling, videocalls, co2_g FROM responses WHERE class_id = ? ORDER BY co2_g DESC, id'),
    responseByReceipt: db.prepare('SELECT id FROM responses WHERE class_id = ? AND receipt_hash = ?'),
    insertResponse: db.prepare(
      `INSERT INTO responses (class_id, receipt_hash, streaming, scrolling, videocalls, co2_g, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    updateResponse: db.prepare(
      'UPDATE responses SET streaming = ?, scrolling = ?, videocalls = ?, co2_g = ?, updated_at = ? WHERE id = ?'),
    deleteResponse: db.prepare('DELETE FROM responses WHERE class_id = ? AND id = ?'),
    clearResponses: db.prepare('DELETE FROM responses WHERE class_id = ?'),
    purgeOld: db.prepare('DELETE FROM responses WHERE created_at < ?'),
    // Verwaltung
    countOwners: db.prepare("SELECT COUNT(*) AS n FROM teachers WHERE role = 'owner'"),
    listOwners: db.prepare("SELECT id, name, email, created_at FROM teachers WHERE role = 'owner' ORDER BY id"),
    setRole: db.prepare('UPDATE teachers SET role = ? WHERE id = ?'),
    insertOwner: db.prepare(
      `INSERT INTO teachers (key_hash, name, email, status, role, email_verified_at, approved_at, created_at)
       VALUES (?, ?, ?, 'approved', 'owner', ?, ?, ?)`),
    approvedTeachers: db.prepare("SELECT id, name, email, role FROM teachers WHERE status = 'approved' AND email IS NOT NULL ORDER BY name"),
    totals: db.prepare(`SELECT
      (SELECT COUNT(*) FROM teachers) AS teachers,
      (SELECT COUNT(*) FROM classes) AS classes,
      (SELECT COUNT(*) FROM classes WHERE is_open = 1) AS open_classes,
      (SELECT COUNT(*) FROM responses) AS responses,
      (SELECT COUNT(*) FROM responses WHERE created_at >= ?) AS responses_7d,
      (SELECT AVG(co2_g) FROM responses) AS avg_co2`),
    allTeachers: db.prepare(`SELECT t.id, t.name, t.email, t.status, t.role, t.newsletter, t.email_verified_at, t.approved_at, t.created_at,
      (SELECT COUNT(*) FROM classes c WHERE c.teacher_id = t.id) AS classes,
      (SELECT COUNT(*) FROM responses r JOIN classes c ON c.id = r.class_id WHERE c.teacher_id = t.id) AS responses,
      (SELECT MAX(r.updated_at) FROM responses r JOIN classes c ON c.id = r.class_id WHERE c.teacher_id = t.id) AS last_activity
      FROM teachers t ORDER BY t.id DESC`),
    deleteTeacher: db.prepare('DELETE FROM teachers WHERE id = ?'),
    allClasses: db.prepare(`SELECT c.*, t.name AS teacher_name,
      (SELECT COUNT(*) FROM responses r WHERE r.class_id = c.id) AS response_count,
      (SELECT AVG(co2_g) FROM responses r WHERE r.class_id = c.id) AS avg_co2
      FROM classes c JOIN teachers t ON t.id = c.teacher_id ORDER BY c.created_at DESC, c.id DESC`),
  };

  const classView = (c, count) => ({
    code: c.code,
    name: c.name,
    open: !!c.is_open,
    createdAt: c.created_at,
    ...(count === undefined ? {} : { responseCount: count }),
  });

  return {
    // ---- Konten (E-Mail + Passwort) ----
    accountView(t) {
      return { name: t.name, email: t.email, status: t.status, newsletter: !!t.newsletter, role: t.role };
    },

    /** Neues Konto. Gibt {existing} zurück, wenn die E-Mail schon vergeben ist (ohne das dem Aufrufer zu verraten). */
    async register({ email, password, name, newsletter }) {
      const mail = String(email ?? '').trim().toLowerCase();
      if (mail.length > 120 || !/^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[a-z]{2,}$/i.test(mail)) throw new HttpError(400, 'Bitte gib eine gültige E-Mail-Adresse ein.');
      const clean = String(name ?? '').trim().replace(/\s+/g, ' ');
      if (clean.length < 2 || clean.length > 80) throw new HttpError(400, 'Bitte gib deinen Namen an (2 bis 80 Zeichen).');
      if (typeof password !== 'string' || password.length < 10) throw new HttpError(400, 'Das Passwort braucht mindestens 10 Zeichen.');
      if (password.length > 200) throw new HttpError(400, 'Das Passwort ist zu lang.');
      const existing = q.teacherByEmail.get(mail);
      if (existing) return { existing };
      const optin = newsletter === true;
      const t = now();
      q.insertAccount.run(sha256(generateKey()), clean, mail, await hashPassword(password), optin ? 1 : 0, optin ? t : null, t);
      return { teacher: q.teacherByEmail.get(mail) };
    },

    teacherByEmail: (email) => q.teacherByEmail.get(String(email ?? '').trim().toLowerCase()) ?? null,
    teacherById: (id) => q.teacherById.get(id) ?? null,

    /** E-Mail-Token (Bestätigung oder Passwort-Reset). Ältere Tokens gleicher Art werden ungültig. */
    createEmailToken(teacherId, purpose, ttlMs) {
      const token = newToken();
      q.deleteTokensOf.run(teacherId, purpose);
      q.insertToken.run(sha256(token), teacherId, purpose, new Date(Date.now() + ttlMs).toISOString());
      return token;
    },
    consumeEmailToken(token, purpose) {
      if (typeof token !== 'string' || token.length < 20 || token.length > 80) return null;
      const row = q.tokenByHash.get(sha256(token), purpose, now());
      if (!row) return null;
      q.deleteToken.run(row.token_hash);
      return q.teacherById.get(row.teacher_id) ?? null;
    },

    /** Bestätigt die E-Mail. Gibt {teacher, becamePending} zurück oder null bei ungültigem Link. */
    verifyEmail(token) {
      const t = this.consumeEmailToken(token, 'verify');
      if (!t) return null;
      const was = t.status;
      q.setVerified.run(now(), t.id);
      return { teacher: q.teacherById.get(t.id), becamePending: was === 'pending_email' };
    },

    /** Prüft Zugangsdaten, gibt das Konto zurück oder null. Rechnet auch bei unbekannter E-Mail (Timing). */
    async checkLogin(email, password) {
      const t = q.teacherByEmail.get(String(email ?? '').trim().toLowerCase());
      const ok = await verifyPassword(String(password ?? '').slice(0, 200), t?.password_hash);
      return ok ? t : null;
    },

    createSession(teacherId, ttlMs = 14 * 86400_000) {
      const token = newToken();
      q.insertSession.run(sha256(token), teacherId, now(), new Date(Date.now() + ttlMs).toISOString());
      return token;
    },
    teacherFromSession(token) {
      if (typeof token !== 'string' || token.length < 20 || token.length > 80) return null;
      const t = q.sessionTeacher.get(sha256(token), now());
      return t && t.status === 'approved' ? t : null;
    },
    deleteSession: (token) => void q.deleteSession.run(sha256(String(token ?? ''))),

    async setPassword(teacherId, password) {
      if (typeof password !== 'string' || password.length < 10) throw new HttpError(400, 'Das Passwort braucht mindestens 10 Zeichen.');
      if (password.length > 200) throw new HttpError(400, 'Das Passwort ist zu lang.');
      q.setPassword.run(await hashPassword(password), teacherId);
      q.deleteSessionsOf.run(teacherId);
    },

    updateAccount(t, { newsletter, name }) {
      if (name !== undefined) {
        const clean = String(name).trim().replace(/\s+/g, ' ');
        if (clean.length < 2 || clean.length > 80) throw new HttpError(400, 'Der Name braucht 2 bis 80 Zeichen.');
        q.setName.run(clean, t.id);
      }
      if (newsletter !== undefined) {
        if (typeof newsletter !== 'boolean') throw new HttpError(400, '"newsletter" muss true oder false sein.');
        q.setNewsletter.run(newsletter ? 1 : 0, newsletter ? now() : null, t.id);
      }
      return this.accountView(q.teacherById.get(t.id));
    },

    /** Freischalten oder sperren (durch die Inhaber). */
    setTeacherStatus(id, status) {
      const t = q.teacherById.get(id);
      if (!t) throw new HttpError(404, 'Lehrkraft nicht gefunden.');
      if (!['approved', 'blocked'].includes(status)) throw new HttpError(400, 'Status muss "approved" oder "blocked" sein.');
      if (t.role === 'owner') throw new HttpError(400, 'Inhaber zuerst unter „Inhaber“ entfernen.');
      if (t.status === 'legacy') throw new HttpError(400, 'Alte Schlüssel-Konten haben keine E-Mail und können nicht freigeschaltet werden. Bitte löschen.');
      const wasApproved = t.status === 'approved';
      q.setStatus.run(status, status === 'approved' ? (t.approved_at ?? now()) : t.approved_at, id);
      if (status === 'blocked') q.deleteSessionsOf.run(id);
      return { teacher: q.teacherById.get(id), newlyApproved: status === 'approved' && !wasApproved };
    },

    newsletterList: () => q.newsletterList.all(),
    pendingApprovalCount: () => q.pendingCount.get().n,

    listClasses(teacher) {
      return q.classesOfTeacher.all(teacher.id).map((c) => classView(c, c.response_count));
    },

    createClass(teacher, name) {
      const clean = String(name ?? '').trim().replace(/\s+/g, ' ');
      if (clean.length < 1 || clean.length > 60) throw new HttpError(400, 'Der Klassenname braucht 1 bis 60 Zeichen.');
      if (q.classesOfTeacher.all(teacher.id).length >= 50) throw new HttpError(400, 'Mehr als 50 Klassen sind nicht möglich.');
      for (let i = 0; i < 10; i++) {
        const code = generateClassCode();
        if (q.classByCode.get(code)) continue;
        q.insertClass.run(code, clean, teacher.id, now());
        return classView(q.classByCode.get(code), 0);
      }
      throw new HttpError(500, 'Es konnte kein freier Code erzeugt werden.');
    },

    /** Klasse einer Lehrkraft oder 404 (gleiche Antwort wie "gibt es nicht", damit nichts verraten wird). */
    ownedClass(teacher, code) {
      const c = code && q.classByCode.get(code);
      if (!c || (c.teacher_id !== teacher.id && teacher.role !== 'owner')) throw new HttpError(404, 'Klasse nicht gefunden.');
      return c;
    },

    publicClass(code) {
      const c = code && q.classByCode.get(code);
      if (!c) throw new HttpError(404, 'Diesen Klassen-Code gibt es nicht.');
      return c;
    },

    updateClass(c, { name, open }) {
      let newName = c.name;
      if (name !== undefined) {
        newName = String(name).trim().replace(/\s+/g, ' ');
        if (newName.length < 1 || newName.length > 60) throw new HttpError(400, 'Der Klassenname braucht 1 bis 60 Zeichen.');
      }
      if (open !== undefined && typeof open !== 'boolean') throw new HttpError(400, '"open" muss true oder false sein.');
      q.updateClass.run(newName, (open ?? !!c.is_open) ? 1 : 0, c.id);
      return classView(q.classByCode.get(c.code));
    },

    deleteClass(c) {
      q.deleteClass.run(c.id);
    },

    /** Neue Antwort oder (mit gültigem Beleg) Aktualisierung der eigenen Antwort. */
    submit(c, body) {
      if (!c.is_open) throw new HttpError(403, 'Diese Klasse nimmt gerade keine Antworten an.');
      const a = validateAnswers(body);
      const co2 = round1(co2Grams(a));
      const t = now();
      const given = typeof body.receipt === 'string' && body.receipt.length <= 60 ? body.receipt : null;
      if (given) {
        const existing = q.responseByReceipt.get(c.id, sha256(given));
        if (existing) {
          q.updateResponse.run(a.streaming, a.scrolling, a.videocalls, co2, t, existing.id);
          return { receipt: given, updated: true, co2G: co2 };
        }
      }
      const receipt = generateReceipt();
      q.insertResponse.run(c.id, sha256(receipt), a.streaming, a.scrolling, a.videocalls, co2, t, t);
      return { receipt, updated: false, co2G: co2 };
    },

    responses(c) {
      return q.responsesOfClass.all(c.id).map((r) => ({
        id: r.id,
        streaming: r.streaming,
        scrolling: r.scrolling,
        videocalls: r.videocalls,
        co2G: r.co2_g,
      }));
    },

    deleteResponse(c, id) {
      if (!Number.isInteger(id) || q.deleteResponse.run(c.id, id).changes === 0) {
        throw new HttpError(404, 'Antwort nicht gefunden.');
      }
    },

    clearResponses(c) {
      return Number(q.clearResponses.run(c.id).changes);
    },

    // ---- Verwaltung (Inhaber) ----
    listOwners() {
      return q.listOwners.all().map((o) => ({ id: o.id, name: o.name, email: o.email, createdAt: o.created_at }));
    },
    /** Inhaber anlegen oder eine bestehende Lehrkraft zum Inhaber machen. Gibt das Konto zurück. */
    createOwner({ name, email }) {
      const mail = String(email ?? '').trim().toLowerCase();
      if (mail.length > 120 || !/^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[a-z]{2,}$/i.test(mail)) throw new HttpError(400, 'Bitte gib eine gültige E-Mail-Adresse ein.');
      if (q.countOwners.get().n >= MAX_OWNERS) throw new HttpError(400, `Es sind höchstens ${MAX_OWNERS} Inhaber möglich. Entferne zuerst einen.`);
      const existing = q.teacherByEmail.get(mail);
      const t = now();
      if (existing) {
        if (existing.role === 'owner') throw new HttpError(400, 'Diese Person ist schon Inhaber.');
        q.setRole.run('owner', existing.id);
        q.setStatus.run('approved', existing.approved_at ?? t, existing.id);
        q.setVerified.run(existing.email_verified_at ?? t, existing.id);
        return { teacher: q.teacherById.get(existing.id), promoted: true };
      }
      const clean = String(name ?? '').trim().replace(/\s+/g, ' ');
      if (clean.length < 2 || clean.length > 80) throw new HttpError(400, 'Bitte gib den Namen an (2 bis 80 Zeichen).');
      q.insertOwner.run(sha256(generateKey()), clean, mail, t, t, t);
      return { teacher: q.teacherByEmail.get(mail), promoted: false };
    },
    /** Inhaber-Rechte entziehen. Das Konto bleibt als normale Lehrkraft bestehen. */
    removeOwner(id) {
      const o = Number.isInteger(id) ? q.teacherById.get(id) : null;
      if (!o || o.role !== 'owner') throw new HttpError(404, 'Inhaber nicht gefunden.');
      q.setRole.run('teacher', id);
    },
    /** Freigeschaltete Konten, z. B. für die Auswahl beim Anlegen einer Klasse in der Verwaltung. */
    approvedTeachers() {
      return q.approvedTeachers.all().map((t) => ({ id: t.id, name: t.name, email: t.email, role: t.role }));
    },
    createClassFor(teacherId, name) {
      const t = q.teacherById.get(teacherId);
      if (!t || t.status !== 'approved') throw new HttpError(400, 'Bitte wähle eine freigeschaltete Lehrkraft.');
      return this.createClass(t, name);
    },
    /** Protokoll der Verwaltung: wer hat wann was getan (ohne Antworten von Schüler:innen). */
    audit(actor, action, target = '') {
      q.insertAudit.run(now(), String(actor).slice(0, 80), action, String(target).slice(0, 160));
    },
    auditLog(limit = 200) {
      return q.listAudit.all(Math.min(Math.max(Number(limit) || 200, 1), 500));
    },
    overview() {
      const t = q.totals.get(new Date(Date.now() - 7 * 86400_000).toISOString());
      return {
        teachers: t.teachers,
        classes: t.classes,
        openClasses: t.open_classes,
        responses: t.responses,
        responsesLast7Days: t.responses_7d,
        pendingApproval: q.pendingCount.get().n,
        avgCo2G: t.avg_co2 == null ? null : round1(t.avg_co2),
      };
    },
    allTeachers() {
      return q.allTeachers.all().map((t) => ({
        id: t.id, name: t.name, email: t.email, status: t.status, role: t.role, newsletter: !!t.newsletter,
        verifiedAt: t.email_verified_at, approvedAt: t.approved_at, createdAt: t.created_at,
        classes: t.classes, responses: t.responses, lastActivity: t.last_activity,
      }));
    },
    deleteTeacher(id) {
      if (q.teacherById.get(id)?.role === 'owner') throw new HttpError(400, 'Inhaber zuerst unter „Inhaber“ entfernen.');
      if (!Number.isInteger(id) || q.deleteTeacher.run(id).changes === 0) throw new HttpError(404, 'Lehrkraft nicht gefunden.');
    },
    allClasses() {
      return q.allClasses.all().map((c) => ({
        ...classView(c, c.response_count),
        teacher: c.teacher_name,
        avgCo2G: c.avg_co2 == null ? null : round1(c.avg_co2),
      }));
    },

    purgeStale() {
      const t = now();
      q.purgeSessions.run(t);
      q.purgeTokens.run(t);
      // Nie bestätigte Registrierungen nach 7 Tagen entfernen
      q.purgeAudit.run(new Date(Date.now() - 365 * 86400_000).toISOString());
      q.purgeAccounts.run(new Date(Date.now() - 7 * 86400_000).toISOString());
    },

    purgeOlderThan(days) {
      if (!days) return 0;
      const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
      return Number(q.purgeOld.run(cutoff).changes);
    },
  };
}

/** Auswertung für das Dashboard. */
export function computeStats(responses) {
  const n = responses.length;
  const empty = { count: 0, averages: null, totalCo2G: { avg: 0, median: 0, min: 0, max: 0 }, histogram: [], biggest: null };
  if (!n) return empty;

  const avg = {};
  for (const cat of CATEGORIES) avg[cat] = round1(responses.reduce((s, r) => s + r[cat], 0) / n);

  const totals = responses.map((r) => r.co2G).sort((a, b) => a - b);
  const median = n % 2 ? totals[(n - 1) / 2] : (totals[n / 2 - 1] + totals[n / 2]) / 2;

  // Verteilung in 6 gleich breiten Klassen zwischen Minimum und Maximum
  const min = totals[0];
  const max = totals[n - 1];
  const buckets = 6;
  const width = (max - min) / buckets || 1;
  const histogram = Array.from({ length: buckets }, (_, i) => ({
    from: round1(min + i * width),
    to: round1(min + (i + 1) * width),
    count: 0,
  }));
  for (const t of totals) histogram[Math.min(buckets - 1, Math.floor((t - min) / width))].count++;
  if (max === min) {
    histogram.length = 1;
    histogram[0] = { from: round1(min), to: round1(max), count: n };
  }

  // Welche Kategorie verursacht im Schnitt am meisten CO₂?
  const shares = CATEGORIES.map((cat) => ({ category: cat, co2G: round1((avg[cat] * FACTORS[cat]) / 60) }));
  const biggest = shares.reduce((a, b) => (b.co2G > a.co2G ? b : a));

  return {
    count: n,
    averages: avg,
    shares,
    totalCo2G: { avg: round1(totals.reduce((s, t) => s + t, 0) / n), median: round1(median), min: round1(min), max: round1(max) },
    histogram,
    biggest: biggest.category,
  };
}

export function toCsv(c, responses) {
  const esc = (v) => {
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // CSV-Injection in Excel verhindern
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [
    ['Klasse', 'Nr', 'Streaming (min/Tag)', 'Scrollen (min/Tag)', 'Videocalls (min/Tag)', 'CO2 (g/Tag, Beispielwerte)'],
    ...responses.map((r, i) => [c.name, i + 1, r.streaming, r.scrolling, r.videocalls, String(r.co2G).replace('.', ',')]),
  ];
  return '\uFEFF' + rows.map((r) => r.map(esc).join(';')).join('\r\n') + '\r\n';
}
