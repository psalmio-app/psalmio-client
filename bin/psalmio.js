#!/usr/bin/env node
/**
 * psalmio – Aufnahmen und Startzeitpunkte von der Kommandozeile nach Psalmio.
 *
 * Für Gemeinden ohne eigene Automatisierung: ein Aufnahme-PC und eine geplante
 * Aufgabe genügen. Und für Massen-Uploads alter Gottesdienste: eine Schleife
 * über `psalmio upload`. Dazu zwei MCP-Server für KI-Assistenten: `psalmio mcp`
 * für die Mediathek, `psalmio churchtools-mcp` für das ChurchTools der Gemeinde.
 *
 * Adresse und Key kommen aus der Umgebung (PSALMIO_URL, PSALMIO_API_KEY) oder
 * aus einer Datei (--key-file); für ChurchTools ebenso (CHURCHTOOLS_URL,
 * CHURCHTOOLS_TOKEN, --token-file). Key und Token als Argument gibt es mit
 * Absicht nicht: Argumente stehen für jeden Benutzer des Rechners lesbar in der
 * Prozessliste.
 *
 * Rückgabewerte – damit ein Skript darauf reagieren kann:
 *   0  erledigt
 *   1  gescheitert
 *   2  Psalmio führt diesen Termin nicht (überspringen)
 *   3  vorübergehend nicht möglich (später wiederholen); bei `upload` denselben
 *      Befehl mit --resume
 *   64 falsch aufgerufen (auch: unbekannte Option, fehlender Wert)
 */

const fs = require('node:fs');
const client = require('../src');

const HILFE = `psalmio – Aufnahmen und Startzeitpunkte nach Psalmio bringen

  psalmio status
  psalmio event <termin-id>
  psalmio start <termin-id> [--at <unix-sekunden|ISO-zeit>]
  psalmio pause <termin-id> [--at <zeit>]     Pause beginnt, die Aufnahme läuft weiter
  psalmio weiter <termin-id> [--at <zeit>]    die Pause endet
  psalmio upload <datei> --event <termin-id> [--started-at <zeit>] [--resume] [--state <datei>]
  psalmio batch <manifest.tsv> [--window 22:00-06:00] [--window-tz Europe/Berlin]
                               [--state <datei>] [--dry-run]
                               [--root-from /mnt/nas --root-to /Volumes/Videoteam]
  psalmio mcp                  MCP-Server für KI-Assistenten über stdin/stdout (docs/MCP.md)
  psalmio churchtools-mcp      MCP-Server für das ChurchTools der Gemeinde (docs/CHURCHTOOLS.md)
                               [--allow-write | --allow-delete] [--dry-run] [--timezone Europe/Berlin]

upload merkt sich Kennung und Fingerabdruck der Datei (Pfad, Größe, Änderungszeit)
in <datei>.psalmio-upload.json (oder --state), sobald Psalmio den Upload eröffnet hat.
Nach einem Abbruch denselben Befehl mit --resume: Es geht nur weiter, wenn unter dem
Pfad noch dieselbe Datei liegt. Ohne --resume beginnt der Upload von vorn.

batch lädt ein ganzes Archiv: Manifest tabulatorgetrennt mit den Spalten „pfad" und
„ct_id" (oder „event_id"), je Termin eine Datei. Vor jeder Datei wird gewartet, bis der Server mit der
vorigen fertig ist. Der Stand steht in <manifest>.stand.json – abbrechen (Strg+C) und
später neu starten kostet nichts.

--window gilt in der Zeitzone des Rechners, sofern --window-tz nichts anderes sagt.
Auf einem Server in UTC hieße „22:00-06:00" im Sommer 0 bis 8 Uhr deutscher Zeit –
also mitten in den Sonntagmorgen hinein. Die benutzte Zone steht beim Start dabei.

Einrichtung (Umgebungsvariablen):
  PSALMIO_URL       https://gemeinde.psalmio.de
  PSALMIO_API_KEY   aus Psalmio: Einstellungen → API-Keys, Berechtigung „Videotechnik"
                    (für psalmio mcp: Berechtigung „KI-Agent")
  oder --url <adresse> und --key-file <datei mit dem key>

Für psalmio churchtools-mcp:
  CHURCHTOOLS_URL       https://gemeinde.church.tools
  CHURCHTOOLS_TOKEN     Login-Token der Person, mit deren Rechten der Assistent arbeitet
  CHURCHTOOLS_TIMEZONE  Ortszeit für Eingaben und Antworten (Vorgabe Europe/Berlin)
  oder --url <adresse>, --token-file <datei mit dem token>, --timezone <zone>
  Ohne weitere Option: nur lesen. --allow-write: auch schreiben (nicht löschen),
  --allow-delete: auch löschen. --dry-run: Probemodus – die schreibenden Werkzeuge
  zeigen nur, was sie schicken würden. Der Token braucht ein eigenes Dienstkonto
  mit wenigen Rechten, nicht das Konto eines Mitarbeiters (docs/CHURCHTOOLS.md).

  --json            Ergebnis als JSON statt als Text

Optionen gehen als --name wert oder --name=wert und gelten nur beim Befehl,
bei dem sie oben stehen. Zeiten (--at, --started-at) als Unix-Sekunden oder
ISO-Zeit, zwischen 1990 und morgen.
`;

/** Ein Aufruf, der so nicht gemeint sein kann – Rückgabewert 64. */
class Aufruffehler extends Error {}

const SCHALTER = new Set(['json', 'help', 'dry-run', 'resume', 'read-only', 'allow-write', 'allow-delete']);
const MIT_WERT = new Set(['event', 'at', 'started-at', 'url', 'key-file', 'window', 'window-tz', 'state', 'root-from', 'root-to', 'token-file', 'timezone']);

/**
 * Welche Optionen jeder Befehl kennt. Eine bekannte Option am falschen Befehl
 * ist ein Aufruffehler: Vorher galten die Listen oben für alle Befehle, und
 * „psalmio upload aufnahme.mp4 --event 9 --dry-run" lud wirklich hoch und
 * endete mit 0.
 */
const FUER_ALLE = ['json', 'help', 'url', 'key-file'];
// Eine Map, kein Objekt: „psalmio constructor --json" fand sonst die Eigenschaft
// des Objekt-Prototyps und endete mit „erlaubt.has is not a function" statt mit 64
const OPTIONEN = new Map([
  ['status', new Set(FUER_ALLE)],
  ['event', new Set(FUER_ALLE)],
  ['start', new Set([...FUER_ALLE, 'at'])],
  ['pause', new Set([...FUER_ALLE, 'at'])],
  ['weiter', new Set([...FUER_ALLE, 'at'])],
  ['upload', new Set([...FUER_ALLE, 'event', 'started-at', 'resume', 'state'])],
  ['batch', new Set([...FUER_ALLE, 'window', 'window-tz', 'state', 'dry-run', 'root-from', 'root-to'])],
  // Kein --json: Auf stdout geht dort nur JSON-RPC
  ['mcp', new Set(['help', 'url', 'key-file'])],
  ['churchtools-mcp', new Set(['help', 'url', 'token-file', 'timezone', 'read-only', 'allow-write', 'allow-delete', 'dry-run'])],
]);

/**
 * Optionen als --name wert oder --name=wert. Was der Parser nicht kennt, ist ein
 * Fehler: Vorher wurde --window-tz=Europe/Berlin still als unbekannter Name
 * abgelegt – das Zeitfenster fiel weg, und der Lauf lud mitten am Tag.
 */
function argumente(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const gleich = arg.indexOf('=');
    const name = gleich < 0 ? arg.slice(2) : arg.slice(2, gleich);
    if (SCHALTER.has(name)) {
      if (gleich >= 0) throw new Aufruffehler(`--${name} nimmt keinen Wert`);
      flags[name] = true;
    } else if (MIT_WERT.has(name)) {
      const wert = gleich >= 0 ? arg.slice(gleich + 1) : argv[i + 1];
      if (gleich < 0) i += 1;
      if (wert == null || wert === '' || (gleich < 0 && wert.startsWith('--'))) throw new Aufruffehler(`--${name} braucht einen Wert`);
      flags[name] = wert;
    } else {
      throw new Aufruffehler(`Unbekannte Option: --${name}`);
    }
  }
  return { positional, flags };
}

/** Mehr Angaben ohne Namen als der Befehl kennt? Dann ist etwas verrutscht – z. B. „--resume <upload-id>" aus einer älteren Fassung. */
function genau(positional, anzahl) {
  if (positional.length > anzahl) throw new Aufruffehler(`Unerwartetes Argument: ${positional[anzahl]}`);
}

/** Früher liegt keine Aufnahme, die als Datei nach Psalmio kommt. */
const FRUEHESTENS = Date.UTC(1990, 0, 1) / 1000;

/**
 * Unix-Sekunden aus „1790000000" oder „2026-09-20T10:00:00+02:00".
 *
 * Nur, was als Zeitpunkt einer Aufnahme taugt: nicht vor 1990 und höchstens
 * einen Tag in der Zukunft. Vorher ging jeder Wert durch – „2026" landete 1970,
 * ein Zeitstempel in Millisekunden im Jahr 58698, und der Aufruf endete mit 0.
 */
function zeitpunkt(wert, jetzt = Date.now()) {
  if (wert == null) return undefined;
  let sekunden;
  if (/^\d+$/.test(wert)) {
    sekunden = Number(wert);
  } else {
    const ms = Date.parse(wert);
    if (Number.isNaN(ms)) throw new Aufruffehler(`Zeitangabe nicht lesbar: ${wert} (erwartet: Unix-Sekunden oder ISO-Zeit wie 2026-09-20T10:00:00+02:00)`);
    sekunden = Math.floor(ms / 1000);
  }
  const spaetestens = Math.floor(jetzt / 1000) + 24 * 60 * 60;
  if (sekunden < FRUEHESTENS || sekunden > spaetestens) {
    const hinweis = /^\d{13}$/.test(wert) ? ' – Millisekunden? Erwartet sind Sekunden' : '';
    throw new Aufruffehler(`Zeitangabe unplausibel: ${wert} wäre ${new Date(sekunden * 1000).toISOString()}${hinweis} (erlaubt: 1990 bis morgen)`);
  }
  return sekunden;
}

function konfiguration(flags) {
  let apiKey = process.env.PSALMIO_API_KEY || '';
  if (flags['key-file']) apiKey = fs.readFileSync(flags['key-file'], 'utf8').trim();
  return {
    baseUrl: client.normalizeBaseUrl(flags.url || process.env.PSALMIO_URL),
    apiKey,
    // nur gegen ein lokales Psalmio nötig, siehe src/api.js
    tenantId: process.env.PSALMIO_TENANT || undefined,
  };
}

/**
 * Die Einrichtung für `psalmio churchtools-mcp`. Der Modus steht in der
 * Konfiguration des Assistenten (`"args": ["churchtools-mcp", "--allow-write"]`),
 * damit er sich nicht aus Versehen über eine Umgebungsvariable ändert.
 *
 * Vorgabe ist seit 0.4.0 „nur lesen“: Ein Token kann in ChurchTools alles, was
 * seine Person kann (seit August 2026 gibt es keine abgestuften Token-Rechte
 * mehr), und ein öffentlicher Server soll nicht von selbst schreiben (Tim Fast).
 */
function churchtoolsKonfiguration(flags) {
  if (flags['read-only'] && (flags['allow-write'] || flags['allow-delete'] || flags['dry-run'])) {
    throw new Aufruffehler('--read-only schließt --allow-write, --allow-delete und --dry-run aus');
  }
  let token = process.env.CHURCHTOOLS_TOKEN || '';
  if (flags['token-file']) token = fs.readFileSync(flags['token-file'], 'utf8').trim();
  return {
    baseUrl: client.churchtools.normalisiereAdresse(flags.url || process.env.CHURCHTOOLS_URL),
    token,
    modus: flags['allow-delete'] ? 'loeschen' : flags['allow-write'] || flags['dry-run'] ? 'schreiben' : 'lesen',
    probe: Boolean(flags['dry-run']),
    zeitzone: flags.timezone || process.env.CHURCHTOOLS_TIMEZONE || 'Europe/Berlin',
  };
}

function ende(result, flags, text, hinweis) {
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(text(result));
  } else {
    console.error(`Fehler: ${result.error}${result.code ? ` [${result.code}]` : ''}`);
    if (hinweis) console.error(hinweis);
  }
  if (result.ok) return 0;
  if (client.isUnknownEvent(result)) return 2;
  if (client.isTemporaryOutage(result) || (result.stage === 'upload' && result.uploadId)) return 3;
  return 1;
}

async function main() {
  const { positional, flags } = argumente(process.argv.slice(2));
  const [befehl, erstes] = positional;
  if (flags.help || !befehl) { console.log(HILFE); return befehl ? 0 : 64; }
  // Vor allem anderen – auch vor dem Lesen des Keys: Was nicht zum Befehl passt, wird nicht still übergangen
  const erlaubt = OPTIONEN.get(befehl);
  for (const name of Object.keys(flags)) {
    if (erlaubt && !erlaubt.has(name)) throw new Aufruffehler(`--${name} gilt nicht für „psalmio ${befehl}"`);
  }
  // Vor der Psalmio-Einrichtung: Hier gehört --url zu ChurchTools, und ein Psalmio-Key wird nicht gebraucht
  if (befehl === 'churchtools-mcp') {
    genau(positional, 1);
    return client.churchtools.serve(churchtoolsKonfiguration(flags));
  }
  const config = konfiguration(flags);

  if (befehl === 'status') {
    genau(positional, 1);
    return ende(await client.checkConnection(config), flags, (r) => `Verbunden mit Psalmio – Gemeinde: ${r.data?.tenant ?? '?'}`);
  }
  if (befehl === 'event' && erstes) {
    genau(positional, 2);
    return ende(await client.getEvent(config, erstes), flags, (r) => JSON.stringify(r.data, null, 2));
  }
  if (befehl === 'start' && erstes) {
    genau(positional, 2);
    const at = zeitpunkt(flags.at) ?? Math.floor(Date.now() / 1000);
    return ende(await client.startEvent(config, erstes, at), flags, (r) =>
      r.data?.already_started ? 'Der Termin lief schon – nichts geändert.' : 'Termin gestartet.');
  }
  if (befehl === 'pause' && erstes) {
    genau(positional, 2);
    return ende(await client.pauseEvent(config, erstes, zeitpunkt(flags.at)), flags, (r) => {
      if (r.data?.already_paused) return 'Es lief schon eine Pause – nichts geändert.';
      const beendet = r.data?.ended_item ? ` „${r.data.ended_item}" ist damit beendet.` : '';
      return `Pause läuft.${beendet}`;
    });
  }
  if (befehl === 'weiter' && erstes) {
    genau(positional, 2);
    return ende(await client.resumeEvent(config, erstes, zeitpunkt(flags.at)), flags, (r) =>
      r.data?.not_paused ? 'Es lief keine Pause – nichts geändert.' : 'Pause beendet, es geht weiter.');
  }
  if (befehl === 'upload' && erstes && flags.event) {
    genau(positional, 2);
    return hochladen(config, erstes, flags);
  }

  if (befehl === 'batch' && erstes) {
    genau(positional, 2);
    return stapel(config, erstes, flags);
  }
  if (befehl === 'mcp') {
    genau(positional, 1);
    return client.mcp.serve(config);
  }

  console.error(HILFE);
  return 64;
}

/**
 * Eine Aufnahme hochladen – und dabei festhalten, was es zum Fortsetzen braucht.
 *
 * Sobald Psalmio den Upload eröffnet hat, stehen Kennung und Fingerabdruck der
 * Datei (Pfad, Größe, Änderungszeit) in <datei>.psalmio-upload.json. --resume
 * liest beides von dort; die Kennung von Hand gibt es nicht mehr. So kann die
 * Bibliothek prüfen, ob unter dem Pfad noch dieselbe Datei liegt – vorher ging
 * „--resume <id>" ohne Fingerabdruck durch, und Teile zweier Dateien wurden zu
 * einer Aufnahme.
 */
async function hochladen(config, datei, flags) {
  // Zuerst alles lesen, was scheitern kann – bevor irgendetwas beim Server passiert
  const recordingStartedAt = zeitpunkt(flags['started-at']);
  const merkPfad = flags.state || `${datei}.psalmio-upload.json`;
  let gemerkt = null;
  if (fs.existsSync(merkPfad)) {
    try {
      gemerkt = JSON.parse(fs.readFileSync(merkPfad, 'utf8'));
    } catch (err) {
      console.error(`Fehler: ${merkPfad} ist nicht lesbar (${err.message}). Löschen oder mit --state woanders ablegen.`);
      return 1;
    }
  }
  const passt = gemerkt && gemerkt.eventId === flags.event && gemerkt.baseUrl === config.baseUrl;

  let fortsetzen;
  if (flags.resume) {
    if (!gemerkt) {
      console.error(`Fehler: Nichts zum Fortsetzen – ${merkPfad} gibt es nicht. Ohne --resume beginnt der Upload von vorn.`);
      return 1;
    }
    if (!passt) {
      console.error(`Fehler: ${merkPfad} gehört zu Termin ${gemerkt.eventId} bei ${gemerkt.baseUrl}, nicht zu Termin ${flags.event} bei ${config.baseUrl}.`);
      return 1;
    }
    fortsetzen = { uploadId: gemerkt.uploadId, resumeFile: gemerkt.file };
  } else if (passt && gemerkt.uploadId) {
    // Ein halber Upload von früher, und jetzt beginnt es von vorn: Die alten
    // Teile braucht niemand mehr – gleich zurückgeben statt einen Tag Speicher belegen.
    await client.abortMultipart(config, flags.event, { uploadId: gemerkt.uploadId });
  }

  let letzte = -1;
  const result = await client.uploadRecording(config, flags.event, {
    filePath: datei,
    recordingStartedAt,
    uploadId: fortsetzen?.uploadId,
    resumeFile: fortsetzen?.resumeFile,
    onUploadStart: ({ uploadId, partSize, partCount, file }) => {
      try {
        fs.writeFileSync(merkPfad, JSON.stringify({ baseUrl: config.baseUrl, eventId: flags.event, uploadId, file, partSize, partCount }, null, 2));
      } catch (err) {
        throw new Error(`${merkPfad} nicht schreibbar (${err.code || err.message}) – mit --state <datei> woanders ablegen`);
      }
    },
    onProgress: (p) => {
      if (flags.json || p.percent === letzte) return;
      letzte = p.percent;
      const teil = p.partCount ? ` (Teil ${p.part}/${p.partCount})` : '';
      process.stderr.write(`\r${String(p.percent).padStart(3)} %${teil}   `);
    },
  });
  if (!flags.json) process.stderr.write('\n');

  // Erledigt – oder Psalmio kennt die Kennung nicht mehr: In beiden Fällen gibt es nichts fortzusetzen
  if (result.ok || result.code === 'UPLOAD_NOT_RESUMABLE') fs.rmSync(merkPfad, { force: true });
  let hinweis;
  if (result.code === 'RESUME_FILE_MISMATCH') hinweis = 'Unter dem Pfad liegt eine andere Datei als beim Abbruch – ohne --resume neu hochladen.';
  else if (result.code === 'UPLOAD_NOT_RESUMABLE') hinweis = 'Psalmio hat den halben Upload verworfen – ohne --resume neu hochladen.';
  else if (!result.ok && fs.existsSync(merkPfad) && result.code !== 'RESUME_FILE_MISSING') hinweis = 'Fortsetzen: denselben Befehl mit --resume wiederholen.';
  return ende(result, flags, (r) => `Aufnahme übernommen, Verarbeitung gestartet (Job ${r.data?.job_id ?? '?'}).`, hinweis);
}

const TEXTE = { done: 'übernommen', exists: 'lag schon vor – übersprungen', unknown: 'Termin gibt es in Psalmio nicht – übersprungen', failed: 'GESCHEITERT' };

async function stapel(config, manifestPfad, flags) {
  const manifest = client.parseManifest(fs.readFileSync(manifestPfad, 'utf8'));
  if (manifest.error) { console.error(`Fehler: ${manifest.error}`); return 64; }
  const fenster = client.parseWindow(flags.window, flags['window-tz']);
  if (fenster?.error) { console.error(`Fehler: ${fenster.error}`); return 64; }

  // Die Pfade im Manifest stammen oft von einem anderen Rechner (Container, NAS-Freigabe)
  const rows = manifest.rows.map((row) => ({
    ...row,
    filePath: flags['root-from'] && row.filePath.startsWith(flags['root-from'])
      ? (flags['root-to'] || '') + row.filePath.slice(flags['root-from'].length)
      : row.filePath,
  }));

  const standPfad = flags.state || `${manifestPfad}.stand.json`;
  const state = fs.existsSync(standPfad) ? JSON.parse(fs.readFileSync(standPfad, 'utf8')) : {};
  const erledigt = rows.filter((r) => ['done', 'exists', 'unknown'].includes(state[r.eventId]?.status)).length;
  const fehlend = rows.filter((r) => !fs.existsSync(r.filePath));
  const bytes = rows.reduce((summe, r) => summe + (fs.existsSync(r.filePath) ? fs.statSync(r.filePath).size : 0), 0);
  console.error(`${rows.length} Termine im Manifest (${manifest.skipped} Zeilen ohne Kennung ausgelassen), ${erledigt} schon erledigt, ${(bytes / 1e9).toFixed(1)} GB auf der Platte gefunden.`);
  // Welche Zeitzone gilt, gehört hingeschrieben: Auf einem Server in UTC meint
  // „22:00-06:00" etwas anderes als auf dem Rechner, an dem es jemand eintippt.
  if (fenster) console.error(`Zeitfenster ${flags.window} in der Zone ${fenster.zone}${flags['window-tz'] ? '' : ' (Zone dieses Rechners)'}.`);
  for (const row of fehlend.slice(0, 20)) console.error(`  Datei fehlt: ${row.filePath} (Termin ${row.eventId})`);
  if (fehlend.length > 20) console.error(`  … und ${fehlend.length - 20} weitere`);
  if (flags['dry-run']) return fehlend.length ? 1 : 0;

  const abbruch = new AbortController();
  process.once('SIGINT', () => { console.error('\nAbbruch – der Stand wird gesichert, ein neuer Start setzt fort.'); abbruch.abort(); });

  let letzte = -1;
  const lauf = await client.runBatch(config, rows, {
    state,
    window: fenster,
    signal: abbruch.signal,
    saveState: (stand) => fs.writeFileSync(standPfad, JSON.stringify(stand, null, 2)),
    onEvent: (e) => {
      const zeit = new Date().toLocaleTimeString('de-DE');
      if (e.type === 'start') { letzte = -1; console.error(`[${zeit}] ${e.index}/${e.total}  Termin ${e.eventId}${e.resumed ? ' (wird fortgesetzt)' : ''}: ${e.filePath}`); }
      else if (e.type === 'progress' && e.percent !== letzte && e.percent % 10 === 0) { letzte = e.percent; process.stderr.write(`\r         ${e.percent} %   `); }
      else if (e.type === 'finished') console.error(`\r[${zeit}]          ${TEXTE[e.status] || e.status}${e.status === 'failed' ? `: ${e.error}` : ''}`);
      else if (e.type === 'retry') console.error(`\r[${zeit}]          Versuch ${e.attempt} gescheitert (${e.error}) – wird wiederholt`);
      else if (e.type === 'server-busy') console.error(`[${zeit}] Der Server verarbeitet noch – warte …`);
      else if (e.type === 'window-closed') console.error(`[${zeit}] Außerhalb des Zeitfensters ${flags.window} (${fenster?.zone}) – warte …`);
      else if (e.type === 'file-changed') console.error(`\r[${zeit}]          Datei hat sich geändert – der halbe Upload wird verworfen und neu begonnen (${e.error})`);
      else if (e.type === 'no-queue') console.error(`[${zeit}] Achtung: Diese Psalmio-Fassung meldet ihre Auslastung nicht – es wird ohne Bremse hochgeladen.`);
    },
  });

  const c = lauf.counts;
  const bericht = `übernommen ${c.done}, lag schon vor ${c.exists}, Termin unbekannt ${c.unknown}, gescheitert ${c.failed}, offen ${c.open}`;
  if (flags.json) console.log(JSON.stringify(lauf, null, 2)); else console.log(`Fertig: ${bericht}. Stand: ${standPfad}`);
  if (c.failed) return 1;
  return c.open ? 3 : 0;
}

main().then((code) => { process.exitCode = code; }).catch((err) => {
  console.error(`Fehler: ${err.message}`);
  if (err instanceof Aufruffehler) console.error('Hilfe: psalmio --help');
  process.exitCode = err instanceof Aufruffehler ? 64 : 1;
});
