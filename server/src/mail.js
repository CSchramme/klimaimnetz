import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import crypto from 'node:crypto';

const clean = (s) => String(s).replace(/[\r\n]+/g, ' ').trim();
const addrOf = (s) => (/<([^<>]+)>/.exec(s)?.[1] ?? s).trim();
const encHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);

/** Baut eine einfache Text-Mail (UTF-8, base64) mit Zeilenumbrüchen nach RFC 5322. */
export function buildMessage({ from, to, subject, text }) {
  const fromName = /^(.*?)\s*<.+>$/.exec(clean(from))?.[1]?.replace(/^"|"$/g, '');
  const fromHeader = fromName ? `${encHeader(fromName)} <${addrOf(clean(from))}>` : addrOf(clean(from));
  const body = Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  return [
    `From: ${fromHeader}`,
    `To: ${addrOf(clean(to))}`,
    `Subject: ${encHeader(clean(subject))}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${addrOf(clean(from)).split('@')[1] || 'localhost'}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n');
}

/** Minimaler SMTP-Client ohne Abhängigkeiten: TLS (Port 465) oder STARTTLS (587), AUTH PLAIN/LOGIN. */
export async function sendSmtp(cfg, { to, subject, text }) {
  const message = buildMessage({ from: cfg.from, to, subject, text });
  let socket = cfg.secure
    ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
    : net.connect({ host: cfg.host, port: cfg.port });
  socket.setTimeout(20_000, () => socket.destroy(new Error('SMTP-Zeitüberschreitung')));

  let buf = '';
  let waiter = null;
  let failure = null;
  const feed = (chunk) => {
    buf += chunk.toString('utf8');
    tryResolve();
  };
  const tryResolve = () => {
    if (!waiter) return;
    // Antwort komplett, wenn eine Zeile "NNN " (mit Leerzeichen) vorkommt
    const lines = buf.split('\r\n');
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\d{3} /.test(lines[i])) {
        const reply = lines.slice(0, i + 1);
        buf = lines.slice(i + 1).join('\r\n');
        const w = waiter;
        waiter = null;
        return w.resolve({ code: Number(reply[reply.length - 1].slice(0, 3)), lines: reply });
      }
    }
  };
  const attach = (s) => {
    s.on('data', feed);
    s.on('error', (e) => {
      failure = e;
      if (waiter) { const w = waiter; waiter = null; w.reject(e); }
    });
    s.on('close', () => {
      failure ||= new Error('SMTP-Verbindung unerwartet geschlossen');
      if (waiter) { const w = waiter; waiter = null; w.reject(failure); }
    });
  };
  attach(socket);

  const read = () => new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    waiter = { resolve, reject };
    tryResolve();
  });
  const expect = async (codes, what) => {
    const r = await read();
    if (!codes.includes(r.code)) throw new Error(`SMTP ${what}: ${r.lines.join(' | ').slice(0, 200)}`);
    return r;
  };
  const cmd = async (line, codes, what = line.split(' ')[0]) => {
    socket.write(line + '\r\n');
    return expect(codes, what);
  };

  try {
    await expect([220], 'Begrüßung');
    const name = os.hostname() || 'localhost';
    let ehlo = await cmd(`EHLO ${name}`, [250]);
    if (!cfg.secure && ehlo.lines.some((l) => /STARTTLS/i.test(l))) {
      await cmd('STARTTLS', [220]);
      socket.removeAllListeners('data');
      socket = tls.connect({ socket, servername: cfg.host });
      socket.setTimeout(20_000, () => socket.destroy(new Error('SMTP-Zeitüberschreitung')));
      buf = '';
      attach(socket);
      ehlo = await cmd(`EHLO ${name}`, [250]);
    }
    if (cfg.user) {
      const plain = Buffer.from(`\0${cfg.user}\0${cfg.pass}`).toString('base64');
      await cmd(`AUTH PLAIN ${plain}`, [235], 'AUTH');
    }
    await cmd(`MAIL FROM:<${addrOf(clean(cfg.from))}>`, [250]);
    await cmd(`RCPT TO:<${addrOf(clean(to))}>`, [250, 251], 'RCPT');
    await cmd('DATA', [354]);
    socket.write(message.replace(/^\./gm, '..') + '\r\n.\r\n');
    await expect([250], 'Senden');
    socket.write('QUIT\r\n');
  } finally {
    socket.destroy();
  }
}

/** Liefert eine sendMail({to, subject, text})-Funktion. Ohne SMTP-Host: nur Log (Entwicklung). */
export function createMailer(config, log = console) {
  const sent = [];
  async function sendMail(mail) {
    sent.push(mail);
    if (sent.length > 50) sent.shift();
    if (!config.smtp.host) {
      log.log(`[mail:nur-log] An: ${mail.to}\nBetreff: ${mail.subject}\n${mail.text}\n`);
      return;
    }
    await sendSmtp(config.smtp, mail);
  }
  /** Ohne Warten auf den Versand, Fehler landen nur im Log. */
  const queue = (mail) => {
    sendMail(mail).catch((err) => log.error(`[mail] Senden an ${mail.to} fehlgeschlagen: ${err.message}`));
  };
  return { sendMail, queue, sent };
}

// ---- Texte ----
const sign = '\n\nViele Grüße\nklimaimnetz.de';

export const mails = {
  verify: ({ name, link, newsletter }) => ({
    subject: 'Bitte bestätige deine E-Mail-Adresse',
    text: `Hallo ${name},\n\nschön, dass du klimaimnetz.de mit deiner Klasse nutzen möchtest. Bitte bestätige deine E-Mail-Adresse:\n\n${link}\n\nDer Link gilt 48 Stunden. Danach prüfen wir dein Konto und schalten es frei. Du bekommst dann noch eine E-Mail.${newsletter ? '\n\nDu hast dich außerdem für unseren Newsletter angemeldet. Mit dem Klick auf den Link bestätigst du auch das. Abmelden kannst du dich jederzeit im Dashboard unter „Konto“.' : ''}\n\nWenn du dich nicht registriert hast, kannst du diese E-Mail ignorieren.${sign}`,
  }),
  alreadyRegistered: ({ link }) => ({
    subject: 'Du hast schon ein Konto bei klimaimnetz.de',
    text: `Hallo,\n\nzu dieser E-Mail-Adresse gibt es schon ein Konto. Du kannst dich hier anmelden:\n\n${link}\n\nPasswort vergessen? Dort gibt es einen Link zum Zurücksetzen.\n\nWenn du das nicht warst, kannst du diese E-Mail ignorieren.${sign}`,
  }),
  newTeacher: ({ name, email, link }) => ({
    subject: `Neue Lehrkraft wartet auf Freischaltung: ${name}`,
    text: `${name} (${email}) hat die E-Mail-Adresse bestätigt und wartet auf Freischaltung.\n\nZur Verwaltung:\n${link}${sign}`,
  }),
  approved: ({ name, link }) => ({
    subject: 'Dein Konto ist freigeschaltet',
    text: `Hallo ${name},\n\ndein Konto bei klimaimnetz.de ist freigeschaltet. Du kannst jetzt Klassen anlegen:\n\n${link}${sign}`,
  }),
  inviteOwner: ({ name, link, adminLink }) => ({
    subject: 'Einladung als Inhaber von klimaimnetz.de',
    text: `Hallo ${name},\n\ndu wurdest als Inhaber von klimaimnetz.de eingeladen. Lege hier dein Passwort fest (der Link gilt 72 Stunden):\n\n${link}\n\nDanach meldest du dich mit deiner E-Mail-Adresse und dem Passwort an:\n- Verwaltung: ${adminLink}\n- Dashboard (du bist damit auch Lehrkraft): ${adminLink.replace('/admin/', '/dashboard/')}${sign}`,
  }),
  promotedOwner: ({ name, adminLink }) => ({
    subject: 'Du bist jetzt Inhaber von klimaimnetz.de',
    text: `Hallo ${name},\n\ndein Konto hat jetzt Inhaber-Rechte. Die Verwaltung findest du hier:\n\n${adminLink}\n\nMelde dich mit deinen bisherigen Zugangsdaten an.${sign}`,
  }),
  reset: ({ name, link }) => ({
    subject: 'Passwort zurücksetzen',
    text: `Hallo ${name},\n\nmit diesem Link kannst du ein neues Passwort setzen. Er gilt 1 Stunde:\n\n${link}\n\nWenn du das nicht angefordert hast, kannst du diese E-Mail ignorieren. Dein Passwort bleibt dann unverändert.${sign}`,
  }),
};
