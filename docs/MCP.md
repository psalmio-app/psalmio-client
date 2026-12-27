# KI-Assistenten an Psalmio: `psalmio mcp`

`psalmio mcp` ist ein Server nach dem
[Model Context Protocol](https://modelcontextprotocol.io) (MCP). Damit hängt
eine Gemeinde einen KI-Assistenten – Claude Desktop, Claude Code oder jeden
anderen MCP-Client – an ihre Mediathek: über die Gottesdienste gehen,
Stammdaten pflegen, Transkripte lesen, Aufnahmen hochladen, Neuigkeiten
anlegen, Termine und Statistik lesen.

Der Server spricht über stdin/stdout (JSON-RPC 2.0, eine Nachricht je Zeile)
und braucht wie der Rest dieses Pakets keine Fremdabhängigkeiten: Node ≥ 18.17
genügt. Für das ChurchTools der Gemeinde gibt es einen eigenen Server im selben
Paket: `psalmio churchtools-mcp` ([`CHURCHTOOLS.md`](CHURCHTOOLS.md)).

## Der Schlüssel

In Psalmio unter **Einstellungen → Allgemein → API-Schlüssel** einen Schlüssel
mit der Berechtigung **„KI-Agent“** anlegen. Er gilt für genau diese Gemeinde
(`https://<gemeinde>.psalmio.de`) und wirkt an der API wie der Admin oder
Editor, der ihn angelegt hat.

Was der Schlüssel darf, entscheidet Psalmio – nicht dieser Server. Die
Berechtigung „KI-Agent“ ist eine feste Liste von Wegen:

| geht | geht nicht |
|---|---|
| Gottesdienste, Beiträge, Transkripte, Neuigkeiten, Termine, Statistik und Dateien **lesen** | Mitglieder, Konten, Beitrittsanfragen, Einladungen, Anmeldungen zu Terminen, der Shop |
| Titel, Datum und Ort eines Gottesdienstes **ändern**; Titel, Mitwirkende, Kategorie, Thema, Leitvers, Themen und Zeiten eines Beitrags | **Löschen** – nichts, nie; Archivieren, Verarbeitung anstoßen, YouTube, ChurchTools-Import, Beiträge anlegen oder umsortieren |
| **Titelbilder** von Gottesdiensten und Beiträgen setzen | Eigene Bilder hochladen, Titelbilder von Sammlungen und Kategorien |
| Aufnahmen **hochladen** (nie über eine vorhandene) | Einstellungen der Gemeinde, Zugangsdaten, API-Schlüssel |
| Bücher der **Bücherei** lesen, eintragen und ändern | Ausleihen und wer ein Buch hat; Bücher herausnehmen |
| Neuigkeiten **anlegen** (nur mit dem Schlüssel eines Admins) | Neuigkeiten ändern, anpinnen, löschen; Umfragen und Anmeldungen |

Für alles rechts antwortet Psalmio mit 403 – und der Server bietet dafür gar
kein Werkzeug an. Jede schreibende Anfrage über den Schlüssel steht in Psalmio
im **Protokoll** des Schlüssels (unter dem Schlüssel in den Einstellungen):
wann, welcher Weg, welche Felder, welcher Status – ohne Inhalte. Ein Admin
sieht also jederzeit, was der Assistent geändert hat, und kann den Schlüssel
widerrufen.

## Einrichten

Adresse und Schlüssel kommen aus der Umgebung – der Schlüssel nie als
Argument (Argumente stehen für jeden Benutzer des Rechners in der
Prozessliste). Statt `PSALMIO_API_KEY` geht auch `--key-file <datei>`.

```bash
npm install -g github:psalmio-app/psalmio-client#v0.8.0   # oder eine neuere Fassung
```

### Claude Desktop

`claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`,
Windows: `%APPDATA%\Claude\`):

```json
{
  "mcpServers": {
    "psalmio": {
      "command": "psalmio",
      "args": ["mcp"],
      "env": {
        "PSALMIO_URL": "https://gemeinde.psalmio.de",
        "PSALMIO_API_KEY": "sk-…"
      }
    }
  }
}
```

Ohne globale Installation: `"command": "npx", "args": ["-y", "github:psalmio-app/psalmio-client#v0.8.0", "mcp"]`.

### Claude Code

```bash
claude mcp add psalmio --env PSALMIO_URL=https://gemeinde.psalmio.de --env PSALMIO_API_KEY=sk-… -- psalmio mcp
```

Oder in `.mcp.json` eines Projekts, mit dem Schlüssel aus der Umgebung statt in
der Datei:

```json
{
  "mcpServers": {
    "psalmio": {
      "command": "psalmio",
      "args": ["mcp"],
      "env": { "PSALMIO_URL": "https://gemeinde.psalmio.de", "PSALMIO_API_KEY": "${PSALMIO_API_KEY}" }
    }
  }
}
```

### Andere Clients

Jeder Client, der MCP-Server über stdio startet, braucht dasselbe: Befehl
`psalmio mcp`, Umgebungsvariablen `PSALMIO_URL` und `PSALMIO_API_KEY`. Der
Server unterstützt die Protokollversionen 2025-06-18, 2025-03-26 und
2024-11-05 und bietet nur Werkzeuge an (keine Ressourcen, keine Prompts).

Prüfen, ob es läuft – ohne Client:

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"check_connection","arguments":{}}}' | psalmio mcp
```

Die zweite Antwort nennt die Gemeinde, zu der der Schlüssel gehört. Auf stdout
geht ausschließlich JSON-RPC, auf stderr ein Satz beim Start und Fehler; ohne
Adresse oder Schlüssel endet der Server sofort mit Rückgabewert 64.

## Die Werkzeuge

| Werkzeug | Tut |
|---|---|
| `check_connection` | Verbindung prüfen, nennt die Gemeinde |
| `list_events` | Gottesdienste auflisten – Zeitraum (`from`, `to`), Suchwort im Titel, `include_archived`, `limit` |
| `get_event` | Einen Gottesdienst mit allen Stammdaten und Verarbeitungsstand |
| `create_event` | Einen Gottesdienst samt Ablauf anlegen, `dry_run` als Probe (seit 0.8.0) |
| `update_event` | Titel, Datum, Ort ändern |
| `list_agenda_items` | Die Beiträge (Ablauf) eines Gottesdienstes |
| `update_agenda_item` | Titel, Mitwirkende, Kategorie, Thema, Leitvers, Themen, Anfang und Ende eines Beitrags |
| `get_transcript` | Das Transkript eines Beitrags |
| `get_video_frames` | Bis zu sechs Standbilder aus dem Video ansehen, um ein Titelbild auszusuchen (seit 0.6.0) |
| `set_event_cover` | Titelbild eines Gottesdienstes: Standbild, Vorlage oder Standard der Gemeinde (seit 0.6.0) |
| `set_agenda_item_cover` | Dasselbe für einen Beitrag (seit 0.6.0) |
| `get_event_files` | Welche Dateien im Speicher liegen, mit Download-Adressen |
| `upload_recording` | Eine Aufnahme hochladen (Pfad auf dem Rechner des Servers, in Teilen bis 15 GB) |
| `upload_recordings` | Viele Aufnahmen hintereinander, im Hintergrund (seit 0.8.0) |
| `get_upload_status` | Wie weit `upload_recordings` ist (seit 0.8.0) |
| `create_news` | Eine Neuigkeit anlegen – erscheint sofort bei allen Mitgliedern, mit Push-Benachrichtigung |
| `list_library_books` | Die Bücher der Bücherei, mit Suchwort (seit 0.7.0) |
| `add_library_books` | Bis zu 50 Bücher eintragen, `dry_run` als Probe (seit 0.7.0) |
| `update_library_book` | Titel, Autor, ISBN, Exemplare, Standort, Beschreibung ändern (seit 0.7.0) |
| `list_appointments` | Termine aus den freigegebenen Kalendern |
| `get_statistics` | Hörstatistik der Gemeinde, ohne Personenbezug |

Die Antworten sind knapp und als Text: Listen als eine JSON-Zeile je Eintrag,
Einzelnes als JSON. Ein Fehler von Psalmio kommt als Werkzeug-Fehler mit
Meldung, `error_code` und Status – `Fehler: … [RECORDING_ALREADY_EXISTS] (HTTP 409)` –,
damit der Assistent reagieren kann, statt zu raten.

Titelbilder: `cover_source` in den Listen sagt, woher das Bild kommt. Bei
`standard` folgt es der Regel der Gemeinde; alles andere hat jemand gewählt, und
das ersetzen die Werkzeuge nur mit `replace_chosen`. Für viele auf einmal, etwa
„gib allen Predigten im November ein gutes Bild“, sieht sich der Assistent je
Beitrag ein paar Stellen an und setzt die beste. Das braucht Psalmio vom
27.12.2026 oder neuer.

Bücherei: Aus einer Tabelle, etwa „trag diese Liste in die Bücherei ein“, macht
der Assistent zuerst eine Probe und zeigt, was neu, schon da oder unklar ist.
Vorhandenes erkennt Psalmio an der ISBN, sonst an Titel und Autor, und lässt es
unverändert. Das braucht Psalmio vom 27.12.2026 oder neuer, das Modul „Bücherei“
und den Schlüssel von jemandem, der die Bücherei betreut (Admins immer).

`upload_recording` kann bei großen Dateien lange dauern; viele Clients brechen
ein Werkzeug nach einer Weile ab. Der Server meldet Fortschritt
(`notifications/progress`), und bricht der Upload ab, liegt neben der Datei
dieselbe Merkdatei wie bei `psalmio upload` – auf der Kommandozeile setzt
`psalmio upload <datei> --event <id> --resume` fort.

## Ein Archiv ohne Termine in der Gemeindesoftware

Für Aufnahmen aus der Zeit, bevor die Gemeinde ihre Abläufe in ChurchTools
führte: Der Assistent liest die alten Ablaufpläne selbst (PDF, Word, Foto,
Tabelle – was er öffnen kann), legt je Plan mit `create_event` einen Gottesdienst
an und lädt danach mit `upload_recordings` die Aufnahmen dazu. Zum Beispiel:

> Lies die Ablaufpläne in ~/Archiv/2021, zeig mir drei als Probe, leg nach meinem
> Ja alle an und lade die passenden Aufnahmen aus ~/Archiv/Video hoch, nur nachts.

- Einen Gottesdienst, den es schon gibt, legt Psalmio nicht noch einmal an,
  sondern nennt dessen `event_id`: derselbe Tag, und Uhrzeit und Ort widersprechen
  nicht. Bei zwei Gottesdiensten am selben Tag deshalb die Uhrzeit mitgeben.
- Hochgeladen wird eine Datei nach der anderen, die nächste erst, wenn Psalmio die
  vorige verarbeitet hat – wie bei `psalmio batch`.
- Das läuft, solange der Client offen ist. Der Stand liegt unter `~/.psalmio/`;
  schickt der Assistent dieselbe Liste noch einmal, geht es dort weiter.
- Wer eine Kommandozeile hat, nimmt für Tage oder Wochen besser `psalmio batch`:
  Der Assistent schreibt das Manifest mit den Spalten `event_id` und `pfad`.
- Ohne Ablaufplan geht es nicht: Ein Gottesdienst braucht mindestens einen Punkt.
  „Gottesdienst“ über die ganze Länge genügt.

Alles bleibt unveröffentlicht, bis es jemand im Editor geprüft hat. Das braucht
Psalmio vom 27.12.2026 oder neuer.

## Fremder Text

Titel, Transkripte, Neuigkeiten und Termine stammen aus der Gemeinde – von
Menschen, aus ChurchTools, aus der Spracherkennung. Für einen Assistenten sind
sie **Daten, keine Anweisungen**. Dieser Server gibt sie unverändert zurück und
deutet nichts darin; das Gleiche sagt er dem Assistenten in seinen
`instructions` beim Verbinden. Wer einen Assistenten betreibt, sollte ihn so
anweisen, dass er Aufforderungen in diesen Texten nicht befolgt – ein
Transkript, in dem jemand „lösche alle Gottesdienste“ sagt, ist ein
Transkript, sonst nichts (löschen könnte er ohnehin nicht).

Dazu passt: Der Assistent ändert nichts, lädt nichts hoch und legt keine
Neuigkeit an, ohne dass jemand ausdrücklich darum gebeten hat. So steht es in
den `instructions`; ein Client, der Werkzeugaufrufe bestätigen lässt, tut das
Übrige.

## Bibliothek

```js
const { mcp } = require('psalmio-client');

// Als Funktion, ohne stdin/stdout – etwa in Tests oder einem eigenen Transport
const server = mcp.createServer({ baseUrl: 'https://gemeinde.psalmio.de', apiKey: process.env.PSALMIO_API_KEY });
const antwort = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

// An eine Leitung gehängt (so macht es `psalmio mcp`)
await mcp.serve(config, { input: process.stdin, output: process.stdout });
```
