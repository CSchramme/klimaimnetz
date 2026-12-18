import { CATEGORIES, FACTORS, MAX_MINUTES, MAX_OWNERS } from './config.js';
import { generateClassCode, generateKey, generateReceipt, sha256 } from './security.js';

const now = () => new Date().toISOString();

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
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
    teacherByHash: db.prepare('SELECT * FROM teachers WHERE key_hash = ?'),
    insertTeacher: db.prepare('INSERT INTO teachers (key_hash, name, created_at) VALUES (?, ?, ?)'),
    classByCode: db.prepare('SELECT * FROM classes WHERE code = ?'),
    insertClass: db.prepare('INSERT INTO classes (code, name, teacher_id, is_open, created_at) VALUES (?, ?, ?, 1, ?)'),
    classesOfTeacher: db.prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM responses r WHERE r.class_id = c.id) AS response_count
       FROM classes c WHERE c.teacher_id = ? ORDER BY c.created_at DESC, c.id DESC`),
    updateClass: db.prepare('UPDATE classes SET name = ?, is_open = ? WHERE id = ?'),
    deleteClass: db.prepare('DELETE FROM classes WHERE id = ?'),
    responsesOfClass: db.prepare(
      'SELECT id, streaming, scrolling, videocalls, co2_g, created_at, updated_at FROM responses WHERE class_id = ? ORDER BY id'),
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
    adminByHash: db.prepare('SELECT * FROM admins WHERE key_hash = ?'),
    touchAdmin: db.prepare('UPDATE admins SET last_seen = ? WHERE id = ?'),
    listAdmins: db.prepare('SELECT id, name, created_at, last_seen FROM admins ORDER BY id'),
    countAdmins: db.prepare('SELECT COUNT(*) AS n FROM admins'),
    insertAdmin: db.prepare('INSERT INTO admins (key_hash, name, created_at) VALUES (?, ?, ?)'),
    deleteAdmin: db.prepare('DELETE FROM admins WHERE id = ?'),
    totals: db.prepare(`SELECT
      (SELECT COUNT(*) FROM teachers) AS teachers,
      (SELECT COUNT(*) FROM classes) AS classes,
      (SELECT COUNT(*) FROM classes WHERE is_open = 1) AS open_classes,
      (SELECT COUNT(*) FROM responses) AS responses,
      (SELECT COUNT(*) FROM responses WHERE created_at >= ?) AS responses_7d,
      (SELECT AVG(co2_g) FROM responses) AS avg_co2`),
    allTeachers: db.prepare(`SELECT t.id, t.name, t.created_at,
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
    createTeacher(name = '') {
      const key = generateKey();
      q.insertTeacher.run(sha256(key), String(name).trim().slice(0, 80), now());
      return key;
    },

    teacherFromKey(key) {
      if (typeof key !== 'string' || key.length < 20 || key.length > 80) return null;
      return q.teacherByHash.get(sha256(key)) ?? null;
    },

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
      if (!c || c.teacher_id !== teacher.id) throw new HttpError(404, 'Klasse nicht gefunden.');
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
        createdAt: r.created_at,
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
    adminFromKey(key) {
      if (typeof key !== 'string' || key.length < 20 || key.length > 80) return null;
      const a = q.adminByHash.get(sha256(key));
      if (a) q.touchAdmin.run(now(), a.id);
      return a ?? null;
    },
    listOwners() {
      return q.listAdmins.all().map((a) => ({ id: a.id, name: a.name, createdAt: a.created_at, lastSeen: a.last_seen }));
    },
    createOwner(name) {
      const clean = String(name ?? '').trim().replace(/\s+/g, ' ');
      if (clean.length < 1 || clean.length > 60) throw new HttpError(400, 'Der Name braucht 1 bis 60 Zeichen.');
      if (q.countAdmins.get().n >= MAX_OWNERS) throw new HttpError(400, `Es sind höchstens ${MAX_OWNERS} Zugänge möglich. Entferne zuerst einen.`);
      const key = generateKey().replace('lk_', 'ik_');
      q.insertAdmin.run(sha256(key), clean, now());
      return key;
    },
    deleteOwner(id) {
      if (!Number.isInteger(id) || q.deleteAdmin.run(id).changes === 0) throw new HttpError(404, 'Zugang nicht gefunden.');
    },
    overview() {
      const t = q.totals.get(new Date(Date.now() - 7 * 86400_000).toISOString());
      return {
        teachers: t.teachers,
        classes: t.classes,
        openClasses: t.open_classes,
        responses: t.responses,
        responsesLast7Days: t.responses_7d,
        avgCo2G: t.avg_co2 == null ? null : round1(t.avg_co2),
      };
    },
    allTeachers() {
      return q.allTeachers.all().map((t) => ({ id: t.id, name: t.name, createdAt: t.created_at, classes: t.classes, responses: t.responses, lastActivity: t.last_activity }));
    },
    deleteTeacher(id) {
      if (!Number.isInteger(id) || q.deleteTeacher.run(id).changes === 0) throw new HttpError(404, 'Lehrkraft nicht gefunden.');
    },
    allClasses() {
      return q.allClasses.all().map((c) => ({
        ...classView(c, c.response_count),
        teacher: c.teacher_name,
        avgCo2G: c.avg_co2 == null ? null : round1(c.avg_co2),
      }));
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
    ['Klasse', 'Nr', 'Streaming (min/Tag)', 'Scrollen (min/Tag)', 'Videocalls (min/Tag)', 'CO2 (g/Tag, Beispielwerte)', 'Eingegangen'],
    ...responses.map((r, i) => [c.name, i + 1, r.streaming, r.scrolling, r.videocalls, String(r.co2G).replace('.', ','), r.createdAt]),
  ];
  return '\uFEFF' + rows.map((r) => r.map(esc).join(';')).join('\r\n') + '\r\n';
}
