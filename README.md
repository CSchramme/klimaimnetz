# klimaimnetz.de

Website, Versionsarchiv und Backend für Klassen-Codes.

```
index.php, versions/, .well-known/   altes System (PHP), unverändert – Links auf /versions/… bleiben gültig
versions/v0.9.0/                     neue Version der Website mit „Mit deiner Klasse teilen“
server/                              Node.js-Backend + Lehrkräfte-Dashboard
```

## Wie es funktioniert

1. Lehrkraft öffnet `/dashboard/`, erzeugt einen **Schlüssel** (ersetzt Login) und legt eine Klasse an → Klassen-Code wie `K7M-4PQ`.
2. Schüler:innen geben den Code im CO₂-Check auf der Startseite ein und senden ihre drei Werte (Minuten pro Tag für Streaming, Scrollen, Videocalls) **ohne Namen**.
3. Das Dashboard zeigt live Durchschnitt, Median, Verteilung und Einzelantworten, mit CSV-Export. Klassen lassen sich schließen, Antworten löschen.

Datenschutz: keine Namen, keine IP in der Datenbank, keine Uhrzeiten und keine Reihenfolge für Lehrkräfte, Beleg und Schlüssel nur als SHA-256-Hash gespeichert. Antworten werden nach `RETENTION_DAYS` (365) gelöscht. Die Datenschutzerklärung in v0.9.0 ist angepasst, enthält aber einen markierten Prüfhinweis für den Schuleinsatz.

## Verwaltung für die Inhaber (`/admin/`)

Eigenes Dashboard für die Inhaber der Seite: Übersicht (Lehrkräfte, Klassen, Antworten), alle Lehrkräfte und Klassen, Klassen schließen/löschen/als CSV laden, Lehrkräfte einladen oder löschen.

- **Hauptschlüssel:** die Umgebungsvariable `ADMIN_TOKEN` (mind. 12 Zeichen). Ohne sie ist `/admin/` abgeschaltet. Mit ihm meldet man sich unter `/admin/` an.
- **3 Zugänge für Inhaber:** Im Reiter „Zugänge“ legt der Hauptschlüssel bis zu 3 persönliche Schlüssel an (`ik_…`, einmalig sichtbar). Sie sehen alles, können aber keine Zugänge verwalten. Entfernte Schlüssel gelten sofort nicht mehr.
- Ist `ADMIN_TOKEN` gesetzt, können sich Lehrkräfte nicht mehr selbst registrieren. Neue Lehrkräfte lädst du in der Verwaltung ein und gibst ihnen den Schlüssel.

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
   - **Dokumentenstamm:** ein leerer Unterordner, z. B. `/httpdocs/public` (anlegen). So liefert Apache/nginx nicht die alte `index.php` aus, sondern alles geht an Node.
   - **Anwendungsstartdatei:** `app.js`
   - **Anwendungsmodus:** production
   - **Benutzerdefinierte Umgebungsvariablen:** `TRUST_PROXY=1`, `ADMIN_TOKEN=<langer Zufallswert>`, optional `DB_FILE=/var/www/vhosts/<domain>/klimaimnetz-data/klimaimnetz.db` (Ordner außerhalb von httpdocs, überlebt Neu-Deployments)
4. **NPM install** ist nicht nötig (keine Pakete). Auf **Anwendung neu starten** klicken.
5. Prüfen: `https://<domain>/healthz`, `/dashboard/`, `/versions/`.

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
| POST | `/api/teachers` | Schlüssel erzeugen (mit `ADMIN_TOKEN`: Header `X-Admin-Token`) |
| * | `/api/admin/...` | Verwaltung: Hauptschlüssel oder Inhaber-Zugang als Bearer |
| GET | `/api/me` | Lehrkraft: eigene Klassen |
| POST | `/api/classes` | Lehrkraft: `{name}` |
| GET/PATCH/DELETE | `/api/classes/:code` | Lehrkraft: Details + Auswertung / `{name?, open?}` / löschen |
| GET | `/api/classes/:code/export.csv` | Lehrkraft |
| DELETE | `/api/classes/:code/responses[/:id]` | Lehrkraft |

Lehrkräfte-Endpunkte erwarten `Authorization: Bearer <Schlüssel>`.
