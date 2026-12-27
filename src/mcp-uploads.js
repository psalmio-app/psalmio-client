/**
 * Viele Aufnahmen hintereinander, während der Assistent weiterarbeitet.
 *
 * Ein Archiv braucht Stunden bis Tage, ein Werkzeugaufruf darf höchstens ein
 * paar Minuten dauern. Deshalb läuft der Stapel hier im Hintergrund des
 * MCP-Servers – mit derselben Logik wie `psalmio batch` (eine Datei nach der
 * anderen, der Server bestimmt das Tempo) –, und der Assistent fragt nach dem Stand.
 *
 * Der Lauf endet mit dem Client. Der Stand liegt in einer Datei im
 * Benutzerordner; dieselbe Liste noch einmal geschickt, geht es dort weiter.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runBatch, parseWindow } = require('./batch');

function createUploads(config, deps = {}) {
  // Je Gemeinde eine Datei – der Fingerabdruck der Adresse, damit nichts darin den Pfad sprengt
  const kennung = crypto.createHash('sha256').update(config.baseUrl ?? '').digest('hex').slice(0, 12);
  const standDatei = path.join(deps.stateDir || path.join(os.homedir(), '.psalmio'), `uploads-${kennung}.json`);
  let lauf = null; // { rows, options, abbruch, ende }
  let stand = null;
  let aktuell = null;
  let fehler;

  const lesen = () => {
    if (stand) return stand;
    try {
      stand = JSON.parse(fs.readFileSync(standDatei, 'utf8'));
    } catch (err) {
      // Eine kaputte Datei überschreibt niemand stillschweigend – darin stehen halbe Uploads
      if (err.code !== 'ENOENT') throw new Error(`Stand nicht lesbar: ${standDatei} (${err.message})`);
      stand = {};
    }
    return stand;
  };
  const schreiben = () => {
    fs.mkdirSync(path.dirname(standDatei), { recursive: true });
    fs.writeFileSync(`${standDatei}.neu`, JSON.stringify(stand, null, 2));
    fs.renameSync(`${standDatei}.neu`, standDatei);
  };

  /** Aufnahmen einreihen – in den laufenden Stapel oder als neuer. `{ error }` oder `{ added }` */
  function einreihen(recordings, fenster) {
    const window = parseWindow(fenster);
    if (window?.error) return { error: window.error };
    const rows = recordings.map((r) => ({ eventId: r.event_id, filePath: path.resolve(r.file_path) }));
    const mehrfach = rows.filter((r, i) => rows.some((andere, j) => j < i && andere.eventId === r.eventId)).map((r) => r.eventId);
    if (mehrfach.length) return { error: `Je Gottesdienst genau eine Datei – mehrfach genannt: ${[...new Set(mehrfach)].join(', ')}` };
    const fehlend = rows.filter((r) => !fs.statSync(r.filePath, { throwIfNoEntry: false })?.isFile()).map((r) => r.filePath);
    if (fehlend.length) return { error: `Nichts gestartet, diese Dateien gibt es hier nicht: ${fehlend.join(', ')}` };

    const eintraege = lesen();
    // Offen im laufenden Stapel heißt: wartet noch oder wird gerade geladen
    const wartet = (r) => Boolean(lauf?.rows.some((w) => w.eventId === r.eventId)) && eintraege[r.eventId]?.status === 'open';
    const andereDatei = rows.filter((r) => wartet(r) && lauf.rows.findLast((w) => w.eventId === r.eventId).filePath !== r.filePath).map((r) => r.eventId);
    if (andereDatei.length) return { error: `Dafür ist schon eine andere Datei eingereiht: ${andereDatei.join(', ')}` };
    const erledigt = ({ eventId, filePath }) => eintraege[eventId]?.filePath === filePath && ['done', 'exists'].includes(eintraege[eventId].status);
    const neu = rows.filter((r) => !wartet(r) && !erledigt(r));
    if (window && lauf) lauf.options.window = window;
    if (!neu.length) return { added: 0 };
    for (const { eventId, filePath } of neu) {
      // Ein frischer Versuch, der einen halben Upload fortsetzt
      const alt = eintraege[eventId];
      eintraege[eventId] = { status: 'open', attempts: 0, filePath, uploadId: alt?.uploadId, uploadFile: alt?.uploadFile };
    }
    schreiben();
    if (lauf) lauf.rows.push(...neu);
    else starten(neu, window);
    return { added: neu.length };
  }

  function starten(rows, window) {
    const abbruch = new AbortController();
    const options = {
      state: stand,
      saveState: schreiben,
      window,
      signal: abbruch.signal,
      onEvent: (e) => {
        if (e.type === 'start') aktuell = { eventId: e.eventId, percent: 0 };
        else if (e.type === 'progress' && aktuell) aktuell.percent = e.percent;
        else if (e.type === 'finished') aktuell = null;
        else if (e.type === 'server-busy') lauf.wartet = 'Psalmio verarbeitet noch eine Aufnahme';
        else if (e.type === 'window-closed') lauf.wartet = 'außerhalb des Zeitfensters';
        if (e.type === 'start') lauf.wartet = undefined;
      },
    };
    lauf = { rows, options, abbruch };
    fehler = undefined;
    const dieser = lauf;
    dieser.ende = runBatch(config, rows, options, deps)
      .catch((err) => { dieser.fehler = err?.message ?? String(err); })
      .finally(() => { lauf = null; aktuell = null; fehler = dieser.fehler; });
  }

  function status() {
    const eintraege = Object.entries(lesen()).map(([eventId, e]) => ({ event_id: eventId, status: e.status, file_path: e.filePath, ...(e.error ? { error: e.error } : {}) }));
    return {
      running: Boolean(lauf),
      ...(aktuell ? { current: { event_id: aktuell.eventId, percent: aktuell.percent } } : {}),
      ...(lauf?.wartet ? { waiting: lauf.wartet } : {}),
      ...(fehler ? { error: fehler } : {}),
      eintraege,
    };
  }

  /** Anhalten, wenn der Client geht – ein halber Upload bleibt fortsetzbar */
  async function beenden() {
    lauf?.abbruch.abort();
    await lauf?.ende;
  }

  return { einreihen, status, beenden, fertig: async () => { await lauf?.ende; } };
}

module.exports = { createUploads };
