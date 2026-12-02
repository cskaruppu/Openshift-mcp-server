/**
 * AI Operations "Start fresh", per cluster.
 *
 * Preview what would change, check every waiting incident against the live
 * cluster, archive the incident sessions and register records up to now, and
 * count everything again from that moment. Nothing is deleted: archived
 * records stay readable ("Everything (archive)"), the audit trail is kept, and
 * a reset can be undone for 7 days. Tickets from a previous ServiceNow
 * instance are marked and never updated again.
 */
import * as ORCH from "./incident-orchestrator.js";
import * as IM from "./incident-manager.js";
import { clusterKey } from "../utils/cluster-id.js";

const KEY = "ai_ops_resets";
const UNDO_DAYS = 7;
let _store = null;
let _mem = { byCluster: {}, history: [] };

export function configureReset({ store } = {}) { _store = store || null; }
export function _resetForTest() { _store = null; _mem = { byCluster: {}, history: [] }; }

async function load() {
  if (_store) { try { const v = await _store.get(KEY); if (v) _mem = { byCluster: {}, history: [], ...v }; } catch { /* memory */ } }
  return _mem;
}
async function save() { if (_store) { try { await _store.set(KEY, _mem); } catch { /* memory */ } } }

/** The latest Start fresh of a cluster (drives "since" figures and the banner), or null. */
export async function lastReset(cluster) {
  const st = await load();
  const r = st.byCluster[clusterKey(cluster)] || null;
  if (!r || r.undone) return null;
  return { ...r, canUndo: !r.undone && Date.now() - Date.parse(r.at) < UNDO_DAYS * 86400000 };
}

const brief = (s) => ({ id: s.id, title: s.title, state: s.state, severity: s.severity, namespace: s.namespace, target: s.target,
  detectedAt: s.detectedAt, incidentNumber: s.incidentNumber || null, snowInstance: s.snowInstance || null, previousInstance: !!s.previousInstance });

/** What Start fresh would do for this cluster. */
export async function preview(cluster, { now = new Date().toISOString() } = {}) {
  const sessions = await ORCH.sessionsOfCluster(cluster, { before: now });
  const records = await IM.openRecordsBefore(cluster, now);
  const cur = ORCH.currentSnowInstance();
  const ticketed = sessions.filter((s) => s.incidentNumber);
  const otherInstance = ticketed.filter((s) => s.previousInstance || (s.snowInstance && s.snowInstance !== cur) || !s.snowInstance);
  const seen = [...new Set(ticketed.map((s) => s.snowInstance).filter(Boolean))];
  return {
    cluster, at: now,
    counts: {
      sessions: sessions.length,
      waiting: sessions.filter((s) => s.state === "awaiting_approval").length,
      open: sessions.filter((s) => s.state !== "closed").length,
      records: records.length,
      tickets: ticketed.length,
      ticketsOtherInstance: otherInstance.length,
    },
    servicenow: { current: cur, previous: seen.filter((h) => h !== cur), changed: seen.some((h) => h !== cur) || otherInstance.length > 0 },
    oldest: sessions.slice().sort((a, b) => Date.parse(a.detectedAt || 0) - Date.parse(b.detectedAt || 0)).slice(0, 5).map(brief),
    sessions: sessions.map(brief),
    records: records.slice(0, 2000).map((r) => ({ id: r.incident_id, title: r.title, severity: r.severity, status: r.status, created_at: r.created_at })),
    last: await lastReset(cluster),
  };
}

/**
 * Start fresh. opts: { by, recheck = true, keepWaiting = false }
 * recheck: look at each waiting incident on the cluster first, so the answer
 * says how many problems are still there (the next scan raises those again).
 */
export async function run(cluster, { by = "admin", recheck = true, keepWaiting = false, check = ORCH.checkStillPresent } = {}) {
  const at = new Date().toISOString();
  const id = `rs-${Date.now().toString(36)}`;
  const pv = await preview(cluster, { now: at });
  const all = await ORCH.sessionsOfCluster(cluster, { before: at });
  const toArchive = all.filter((s) => !(keepWaiting && s.state === "awaiting_approval"));
  const verdicts = {}, tally = { present: 0, gone: 0, cleared: 0, unknown: 0 };
  if (recheck) {
    for (const s of toArchive.filter((x) => x.state !== "closed").slice(0, 300)) {
      const r = await check(s);
      verdicts[s.id] = r; tally[r.verdict] = (tally[r.verdict] || 0) + 1;
    }
  }
  // Their tickets are no longer ours to update (old instance, or archived).
  const archivedSessions = await ORCH.archiveSessions(toArchive.map((s) => s.id), { resetId: id, by, reason: "Start fresh", verdicts });
  const records = await IM.archiveOpenRecords({ cluster, before: at, resetId: id, actor: by });
  const rec = {
    id, at, by, cluster: clusterKey(cluster), snowInstance: ORCH.currentSnowInstance(),
    counts: { ...pv.counts, archivedSessions, archivedRecords: records.length },
    recheck: recheck ? tally : null, records, undone: false,
  };
  const st = await load();
  st.byCluster[rec.cluster] = rec;
  st.history.unshift({ ...rec, records: undefined });
  st.history = st.history.slice(0, 50);
  await save();
  return { ...rec, records: undefined, archive: { sessions: pv.sessions, records: pv.records } };
}

/** Undo the latest Start fresh of a cluster (within 7 days). */
export async function undo(cluster, { by = "admin" } = {}) {
  const st = await load();
  const rec = st.byCluster[clusterKey(cluster)];
  if (!rec || rec.undone) throw Object.assign(new Error("Nothing to undo for this cluster"), { status: 404 });
  if (Date.now() - Date.parse(rec.at) > UNDO_DAYS * 86400000) throw Object.assign(new Error(`A fresh start can be undone for ${UNDO_DAYS} days only`), { status: 409 });
  const sessions = await ORCH.restoreArchived(rec.id);
  const records = await IM.restoreArchivedRecords(rec.records || [], { resetId: rec.id, actor: by });
  rec.undone = { at: new Date().toISOString(), by, sessions, records };
  const h = st.history.find((x) => x.id === rec.id);
  if (h) h.undone = rec.undone;
  await save();
  return { id: rec.id, sessions, records };
}

/** Archive as CSV (sessions and register records), for the download. */
export function toCsv(archive) {
  const esc = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const L = ["kind,id,title,severity,state,namespace,target,opened,ticket,servicenow"];
  for (const s of archive.sessions || []) L.push(["incident", s.id, s.title, s.severity, s.state, s.namespace, s.target, s.detectedAt, s.incidentNumber, s.previousInstance ? `${s.snowInstance || "previous"} (previous)` : s.snowInstance].map(esc).join(","));
  for (const r of archive.records || []) L.push(["register", r.id, r.title, r.severity, r.status, "", "", r.created_at, "", ""].map(esc).join(","));
  return L.join("\n") + "\n";
}
