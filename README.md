# klimaimnetz.de

Website, Versionsarchiv und Backend für Klassen-Codes.

```
index.php, versions/, .well-known/   altes System (PHP), unverändert – Links auf /versions/… bleiben gültig
versions/v0.9.0/                     neue Version der Website mit „Mit deiner Klasse teilen“
server/                              Node.js-Backend + Lehrkräfte-Dashboard
```

## Wie es funktioniert

1. **Lehrkraft** registriert sich unter `/dashboard/` mit Name, E-Mail und Passwort (optional Newsletter). Sie bekommt eine E-Mail mit Bestätigungslink.
2. Nach der Bestätigung **wartet das Konto auf Freischaltung**. Die Inhaber bekommen eine E-Mail (`ADMIN_NOTIFY_EMAIL`) und schalten das Konto unter `/admin/` frei. Erst dann ist der Login möglich, die Lehrkraft bekommt eine E-Mail.
3. Die Lehrkraft legt eine Klasse an und bekommt einen **Klassencode** wie `K7M-4PQ`.
4. Schülerinnen und Schüler geben den Code im CO₂-Check ein und senden ihre drei Werte (Minuten pro Tag für Streaming, Scrollen, Videocalls) **ohne Namen**.
5. Das Dashboard zeigt live Durchschnitt, Median, Verteilung und Einzelantworten, mit CSV-Export. Klassen lassen sich schließen, Antworten löschen.

Sicherheit und Datenschutz: Passwörter nur als scrypt-Hash, Sitzungen als `HttpOnly`/`SameSite=Strict`-Cookie (14 Tage), Anmelde- und Registrierungs-Limits, Schutz vor fremden Seiten (Origin-Prüfung), Honigtopf gegen Bots. Antworten enthalten keine Namen, keine IP, keine Uhrzeiten und keine Reihenfolge für Lehrkräfte. Belege liegen nur als Hash in der Datenbank. Antworten werden nach `RETENTION_DAYS` (365) gelöscht, nie bestätigte Registrierungen nach 7 Tagen.

## Verwaltung für die Inhaber (`/admin/`)

Reiter: Übersicht (inkl. wartender Freischaltungen), Lehrkräfte (freischalten, sperren, löschen, suchen, Newsletter-Liste als CSV), Klassen (anlegen für sich selbst oder eine Lehrkraft, umbenennen, schließen, löschen, CSV), Inhaber und Protokoll (wer hat wann was geändert, 12 Monate).

- **Inhaber haben ein normales Konto** (E-Mail + Passwort) und melden sich unter `/admin/` an. Sie sind zugleich Lehrkräfte: eigene Klassen, Auswertung unter `/dashboard/` (dort erscheint der Link „Verwaltung“).
- **Hauptschlüssel:** die Umgebungsvariable `ADMIN_TOKEN` (mind. 12 Zeichen). Damit legt man die ersten Inhaber an (Anmeldung unter „Mit Hauptschlüssel anmelden“). Ohne sie und ohne Inhaber ist `/admin/` abgeschaltet.
- **Bis zu 3 Inhaber:** Im Reiter „Inhaber“ (nur mit Hauptschlüssel) Name und E-Mail eingeben. Die Person bekommt einen Link (72 Stunden), um ein Passwort festzulegen. Der Link wird auch angezeigt, falls Mails nicht ankommen. Gibt es die E-Mail schon als Lehrkraft, wird das Konto direkt zum Inhaber.
- Gemeinsame Oberfläche für Dashboard und Verwaltung liegt in `server/public/shared/` (`/assets/`): Dialoge statt Browser-Popups, Hinweise, Ladeanzeige.
- Alte Schlüssel-Konten aus der ersten Version können sich nicht mehr anmelden. Sie erscheinen als „Altes Schlüssel-Konto“ und lassen sich löschen.

## Starten

Voraussetzung: Node.js ≥ 22.13 (nutzt das eingebaute `node:sqlite`, **keine npm-Pakete nötig**).

```bash
cd server
npm start          # http://127.0.0.1:3000
npm test
```

Der Node-Server liefert auch die Website selbst aus (`/` = neueste Version, `/versions/` = Archiv mit allen alten Ständen), verhält sich dabei wie `index.php`. Konfiguration über Umgebungsvariablen, siehe `server/.env.example`.

## Plesk (Node.js-Erweiterung)

1. Domain → **Node.js** → aktivieren. **Node.js-Version 22** wählen (mindestens 22.13).
2. Repo per **Git** in die Domain ziehen (Plesk → Git) oder per FTP hochladen, sodass `app.js` direkt im Anwendungsordner liegt.
3. Einstellungen in der Node.js-Ansicht:
   - **Anwendungsstammverzeichnis:** der Ordner mit `app.js` (z. B. `/httpdocs`)
   - **Dokumentenstamm:** der **leere Unterordner `public`** (liegt schon im Repo). Das ist wichtig: Plesk liefert alle Dateien im Dokumentenstamm direkt aus. Liegt dort das ganze Projekt, sind Quellcode und die Datenbank per URL abrufbar. Mit leerem Ordner geht alles an Node, und Node gibt nur `/`, `/versions/`, `/dashboard/`, `/admin/` und `/api/` heraus.
   - **Anwendungsstartdatei:** `app.js`
   - **Anwendungsmodus:** production
   - **Benutzerdefinierte Umgebungsvariablen** (Vorlage: `server/.env.example`):
     - `TRUST_PROXY=1`
     - `BASE_URL=https://klimaimnetz.de`
     - `ADMIN_TOKEN=<langer Zufallswert>`
     - `ADMIN_NOTIFY_EMAIL=<Adressen der Inhaber, kommagetrennt>`
     - `SMTP_HOST=plk2.pein-gbr.de`, `SMTP_PORT=587` (STARTTLS) oder `SMTP_PORT=465` mit `SMTP_SECURE=1`
     - `SMTP_USER=<Postfach>`, `SMTP_PASS=<Passwort>` und `MAIL_FROM=klimaimnetz.de <no-reply@klimaimnetz.de>`
     - `DB_FILE=klimaimnetz-data/klimaimnetz.db` (relativ zum Anwendungsordner, Ordner vorher anlegen, überlebt Neu-Deployments)
   - Das SMTP-Passwort gehört nur in Plesk, nie ins Repo. Die Absenderadresse muss zum Postfach passen, sonst lehnt der Mailserver die Mails ab.
4. **NPM install** ist nicht nötig (keine Pakete). Auf **Anwendung neu starten** klicken.
5. Prüfen, dass nichts Unerwünschtes öffentlich ist: `https://<domain>/server/package.json` und `/klimaimnetz-data/` müssen **404** liefern. Dann `https://<domain>/healthz`, `/dashboard/`, `/admin/`, `/versions/`. Beim Start schreibt der Server in das Log, ob `SMTP_HOST`, `BASE_URL` und `ADMIN_TOKEN` gesetzt sind.
6. E-Mail testen: Als Lehrkraft registrieren, der Bestätigungslink muss ankommen. Fehler beim Senden stehen im Node-Log (`[mail] Senden … fehlgeschlagen`).

Hinweis: Der Ordner `server/data` (Standard-Datenbankort) darf nicht beim Deployment gelöscht werden. Mit `DB_FILE` außerhalb des Repos ist das ausgeschlossen.

## Betrieb neben dem PHP-System

Variante A: Node übernimmt alles (empfohlen). Reverse-Proxy auf `127.0.0.1:3000`, `TRUST_PROXY=1` setzen.

Variante B: PHP/Apache liefert weiter `/` und `/versions/`, nur `/api` und `/dashboard` gehen an Node:

```apache
ProxyPass        /api       http://127.0.0.1:3000/api
ProxyPass        /dashboard http://127.0.0.1:3000/dashboard
```

Neue Website-Versionen: Ordner `versions/vX.Y.Z/` mit `index.html` und `changelog.txt` anlegen. Die höchste Versionsnummer ist die Startseite.

## API (Kurzfassung)

| Methode | Pfad | Zugriff |
|---|---|---|
| GET | `/api/join/:code` | öffentlich: Klassenname, offen/geschlossen |
| POST | `/api/join/:code/responses` | öffentlich: `{streaming, scrolling, videocalls, receipt?}` (Minuten 0–720) |
| POST | `/api/auth/register` | `{name, email, password, newsletter?}` |
| POST | `/api/auth/verify` | `{token}` aus der E-Mail |
| POST | `/api/auth/login`, `/logout` | Sitzung per Cookie |
| POST | `/api/auth/forgot`, `/reset` | Passwort zurücksetzen |
| GET/PATCH | `/api/auth/me` | Lehrkraft: Konto, Newsletter |
| GET | `/api/me` | Lehrkraft: eigene Klassen |
| POST | `/api/classes` | Lehrkraft: `{name}` |
| GET/PATCH/DELETE | `/api/classes/:code` | Lehrkraft: Details + Auswertung / `{name?, open?}` / löschen |
| GET | `/api/classes/:code/export.csv` | Lehrkraft |
| DELETE | `/api/classes/:code/responses[/:id]` | Lehrkraft |
| * | `/api/admin/...` | Verwaltung: Hauptschlüssel als `Authorization: Bearer` oder Sitzung eines Inhaber-Kontos |
