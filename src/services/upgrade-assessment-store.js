/**
 * Persistent upgrade assessments.
 *
 * A change request can wait days for CAB approval; the assessment it was raised
 * from must still be there — in the chat card, the sidebar list and the report —
 * after pod restarts and new logins. Postgres when available, memory otherwise
 * (the vm-request-store / doc-deploy-store pattern), written through on every change.
 *
 * IDs are human-readable and stable: UPG-<year>-<4-digit sequence>.
 */

import { query, isEnabled as dbEnabled } from "../utils/db.js";
import { ownCluster, clusterKey } from "../utils/cluster-id.js";

/** Stored cluster key: lower-case; a spoke stores its own name, never "local" (see ownCluster). */
export const storeCluster = (c) => clusterKey(ownCluster(c));

const _mem = new Map();
let _tableReady = null;
let _seq = 0;

async function initTable() {
  if (_tableReady !== null) return _tableReady;
  try {
    if (!(await dbEnabled())) return (_tableReady = false);
    await query(`
      CREATE TABLE IF NOT EXISTS upgrade_assessments (
        id TEXT PRIMARY KEY,
        cluster TEXT NOT NULL DEFAULT 'local',
        from_version TEXT,
        target_version TEXT,
        verdict TEXT,
        score INT,
        status TEXT NOT NULL DEFAULT 'current',
        change_number TEXT,
        conversation_id TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        data JSONB
      )
    `);
    await query(`CREATE INDEX IF NOT EXISTS upgrade_assessments_cluster_idx ON upgrade_assessments (cluster, created_at DESC)`).catch(() => {});
    _tableReady = true;
    await repairSpokeRows();
  } catch (e) {
    console.error("[upgrade-assessments] table init failed, using memory only:", e.message);
    _tableReady = false;
  }
  return _tableReady;
}

/**
 * One-off repair on the hub: assessments a spoke saved as "local" before the fix
 * belong to the cluster their conversation is tagged with.
 */
async function repairSpokeRows() {
  if (String(process.env.MCP_MODE || "").toLowerCase() === "spoke") return;
  const hub = String(process.env.HUB_AGENT_CLUSTER || "hub-cluster").toLowerCase();
  try {
    const r = await query(
      `UPDATE upgrade_assessments a SET cluster = lower(c.cluster), data = jsonb_set(a.data, '{cluster}', to_jsonb(lower(c.cluster)))
         FROM conversations c
        WHERE a.conversation_id = c.id AND a.cluster = 'local' AND c.cluster IS NOT NULL AND lower(c.cluster) NOT IN ('local', $1)
        RETURNING a.id`, [hub]);
    if (r?.rows?.length) { console.log(`[upgrade-assessments] moved ${r.rows.length} assessment(s) from the hub to their spoke cluster`); _mem.clear(); }
  } catch { /* conversations table absent: nothing to repair */ }
}

/** Next readable ID. Uses the highest stored sequence for the year so IDs survive restarts. */
export async function nextId(now = new Date()) {
  const year = now.getUTCFullYear();
  let max = _seq;
  for (const k of _mem.keys()) { const m = k.match(/^UPG-(\d{4})-(\d+)$/); if (m && Number(m[1]) === year) max = Math.max(max, Number(m[2])); }
  if (await initTable()) {
    try {
      const r = await query(`SELECT id FROM upgrade_assessments WHERE id LIKE $1 ORDER BY id DESC LIMIT 1`, [`UPG-${year}-%`]);
      const m = r.rows?.[0]?.id?.match(/-(\d+)$/); if (m) max = Math.max(max, Number(m[1]));
    } catch { /* fall back to memory */ }
  }
  _seq = max + 1;
  return `UPG-${year}-${String(_seq).padStart(4, "0")}`;
}

async function persist(rec) {
  rec.updatedAt = new Date().toISOString();
  _mem.set(rec.id, rec);
  if (_mem.size > 300) _mem.delete(_mem.keys().next().value);
  if (!(await initTable())) return rec;
  try {
    await query(
      `INSERT INTO upgrade_assessments (id, cluster, from_version, target_version, verdict, score, status, change_number, conversation_id, created_at, updated_at, data)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW(),$11)
       ON CONFLICT (id) DO UPDATE SET verdict = EXCLUDED.verdict, score = EXCLUDED.score, status = EXCLUDED.status,
         change_number = EXCLUDED.change_number, updated_at = NOW(), data = EXCLUDED.data`,
      [rec.id, rec.cluster || "local", rec.fromVersion || null, rec.targetVersion || null, rec.verdict || null, rec.score ?? null,
       rec.status || "current", rec.change?.number || null, rec.conversationId || null, rec.createdAt || rec.at || new Date().toISOString(), JSON.stringify(rec)]
    );
  } catch (e) {
    console.error("[upgrade-assessments] persist failed:", e.message);
  }
  return rec;
}

/** Save a new assessment. Marks earlier current assessments for the same cluster+target as superseded. */
export async function saveAssessment(rec) {
  const id = rec.id || await nextId(new Date(rec.at || Date.now()));
  const full = { ...rec, id, cluster: storeCluster(rec.cluster), status: "current", createdAt: rec.createdAt || rec.at || new Date().toISOString() };
  const earlier = (await listAssessments({ cluster: full.cluster, limit: 50 })).filter((a) => a.id !== id && a.targetVersion === full.targetVersion && a.status === "current");
  for (const a of earlier) {
    const old = await getAssessment(a.id);
    if (old) await persist({ ...old, status: "superseded", supersededBy: id });
    if (!full.supersedes) full.supersedes = a.id;
    // A change raised from an earlier assessment carries over: the re-run is still under that change.
    if (old?.change?.number && !full.change) full.change = old.change;
  }
  return persist(full);
}

export async function getAssessment(id) {
  if (_mem.has(id)) return _mem.get(id);
  if (!(await initTable())) return null;
  try {
    const r = await query(`SELECT data FROM upgrade_assessments WHERE id = $1`, [id]);
    const rec = r.rows?.[0]?.data || null;
    if (rec) _mem.set(id, rec);
    return rec;
  } catch { return null; }
}

export async function updateAssessment(id, patch) {
  const cur = await getAssessment(id);
  if (!cur) return null;
  return persist({ ...cur, ...patch });
}

/** Light rows for the sidebar: newest first. */
export async function listAssessments({ cluster = null, limit = 30, includeSuperseded = true } = {}) {
  if (cluster) cluster = storeCluster(cluster);
  let rows = [];
  if (await initTable()) {
    try {
      const r = await query(
        `SELECT data FROM upgrade_assessments ${cluster ? "WHERE cluster = $1" : ""} ORDER BY created_at DESC LIMIT ${Math.max(1, Math.min(200, Number(limit) || 30))}`,
        cluster ? [cluster] : []
      );
      rows = (r.rows || []).map((x) => x.data).filter(Boolean);
      for (const x of rows) if (!_mem.has(x.id)) _mem.set(x.id, x);
    } catch { rows = []; }
  }
  if (!rows.length) rows = [..._mem.values()].filter((x) => !cluster || x.cluster === cluster).sort((a, b) => String(b.createdAt || b.at).localeCompare(String(a.createdAt || a.at))).slice(0, limit);
  if (!includeSuperseded) rows = rows.filter((x) => x.status !== "superseded");
  return rows.map(summaryOf);
}

/** What the sidebar and the chat card need without the full report. */
export function summaryOf(rec) {
  return {
    id: rec.id, cluster: rec.cluster, fromVersion: rec.fromVersion, targetVersion: rec.targetVersion, upgradeType: rec.upgradeType,
    at: rec.at, createdAt: rec.createdAt, verdict: rec.verdict, score: rec.score, headline: rec.headline, impactLine: rec.impactLine,
    status: rec.status, supersedes: rec.supersedes || null, supersededBy: rec.supersededBy || null, auto: rec.auto || null,
    change: rec.change || null, conversationId: rec.conversationId || null,
    tiles: {
      platform: { pass: rec.platform?.pass ?? 0, total: rec.platform?.total ?? 0, fail: rec.platform?.fail ?? 0 },
      operatorsUpdateFirst: rec.operators?.updateFirst?.length ?? 0, operatorBlockers: rec.operators?.blockers?.length ?? 0,
      vmInstalled: !!rec.vm?.installed, vmTotal: rec.vm?.total ?? 0, vmMigrate: rec.vm?.migrate ?? 0,
      vmRestart: rec.vm?.restart?.length ?? 0, vmBlocks: rec.vm?.blocks?.length ?? 0,
      vmRestartWhy: [...new Set((rec.vm?.restart || []).map((v) => v.label).filter(Boolean))].slice(0, 3),
      appOutages: rec.apps?.outages?.length ?? 0, appBlocks: rec.apps?.blocks?.length ?? 0,
    },
    doFirst: (rec.doFirst || []).slice(0, 4), windowMin: rec.window?.totalMin ?? null,
    changes: rec.changes || null,
  };
}

export function _resetStore() { _mem.clear(); _tableReady = null; _seq = 0; }
