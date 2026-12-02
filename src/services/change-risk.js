/**
 * Change risk before deploy: a 0–100 score for a rollout, learned from this
 * cluster's own change → incident history, plus what the change is and where
 * it lands. Used by the "Change risk" page and as a deploy gate
 * (GET /api/intelligence/change-risk/gate → 200 allow / 409 hold).
 * Pure scoring; the route gathers the inputs.
 */
export const HOLD_AT = () => Math.max(30, Math.min(95, Number(process.env.CHANGE_RISK_HOLD) || 70));

const semver = (tag) => { const m = String(tag || "").match(/v?(\d+)\.(\d+)(?:\.(\d+))?/); return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : null; };
export const tagOf = (img) => { const s = String(img || "").split("@")[0]; const i = s.lastIndexOf(":"); return i > s.lastIndexOf("/") ? s.slice(i + 1) : "latest"; };

/** Is `at` inside the peak window ("Mon-Fri 08:00-20:00" by default, CHANGE_RISK_PEAK)? */
export function inPeak(at = new Date(), spec = process.env.CHANGE_RISK_PEAK || "Mon-Fri 08:00-20:00") {
  const D = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  return String(spec).split(";").some((part) => {
    const m = part.trim().match(/^([a-z]{3})(?:-([a-z]{3}))?\s+(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/i);
    if (!m) return false;
    const d = at.getDay(), a = D.indexOf(m[1].toLowerCase()), b = D.indexOf((m[2] || m[1]).toLowerCase());
    const dayOk = a <= b ? d >= a && d <= b : d >= a || d <= b;
    const mins = at.getHours() * 60 + at.getMinutes();
    return dayOk && mins >= +m[3] * 60 + +m[4] && mins < +m[5] * 60 + +m[6];
  });
}

/**
 * change: { namespace, workload, fromImage, toImage, at }
 * facts:  { replicas, memoryLimit, cpuLimit, readinessProbe, pdb, tier, openIncident, sloBurn,
 *           history: { changes, incidents, incidentIds: [] } }  (this workload, last 90 days)
 * → { score, level, decision: "allow"|"hold", reasons: [{points, text, tone}], recommendation }
 */
export function scoreChange(change, facts = {}) {
  const reasons = [];
  let score = 5;
  const add = (points, text, tone = points > 0 ? "bad" : "good") => { score += points; reasons.push({ points, text, tone }); };
  const h = facts.history || {};
  if (h.changes > 0 && h.incidents > 0) {
    const pts = Math.round(Math.min(35, (h.incidents / h.changes) * 45));
    add(pts, `${h.incidents} of the last ${h.changes} changes to ${change.workload} led to an incident within 2 h${h.incidentIds?.length ? ` (${h.incidentIds.slice(0, 3).join(", ")})` : ""}`);
  } else if (h.changes >= 3) add(-5, `The last ${h.changes} changes to ${change.workload} went without an incident`);
  const a = semver(tagOf(change.fromImage)), b = semver(tagOf(change.toImage));
  if (tagOf(change.toImage) === "latest") add(10, "Image tag 'latest' — the version deployed is not pinned");
  else if (a && b && b[0] !== a[0]) add(15, `Major version change (${a[0]} → ${b[0]})`);
  else if (a && b && b[1] !== a[1]) add(5, `Minor version change (${a.join(".")} → ${b.join(".")})`);
  if (facts.tier === 1) add(10, "Tier 1 service");
  if (inPeak(change.at ? new Date(change.at) : new Date())) add(8, "Inside peak hours");
  if (!facts.memoryLimit) add(8, "No memory limit on the container");
  if (facts.readinessProbe === false) add(10, "No readiness probe — traffic reaches pods before they are ready");
  if (facts.replicas === 1) add(6, "Single replica — any failed start is an outage");
  if (facts.pdb === false && facts.replicas > 1) add(3, "No PodDisruptionBudget");
  if (facts.openIncident) add(15, `An incident is open on ${change.workload} right now (${facts.openIncident})`);
  if (facts.sloBurn >= 14.4) add(20, `Error budget burning fast (${facts.sloBurn}×)`);
  else if (facts.sloBurn >= 2) add(8, `Error budget burning (${facts.sloBurn}×)`);
  if (facts.readinessProbe && facts.memoryLimit) add(-3, "Readiness probe and limits set; rollback available", "good");
  score = Math.max(0, Math.min(100, Math.round(score)));
  const level = score >= 67 ? "high" : score >= 34 ? "medium" : "low";
  // A service burning its error budget fast takes no changes until it recovers.
  const decision = score >= HOLD_AT() || facts.sloBurn >= 14.4 ? "hold" : "allow";
  const recs = [];
  if (decision === "hold") recs.push("Deploy as a canary (10% for 15 min) with automatic rollback if the error rate passes 1% or pods restart");
  else if (level === "medium") recs.push("Deploy outside peak hours and watch it for 15 min");
  else recs.push("OK to deploy");
  if (!facts.memoryLimit) recs.push("set a memory limit");
  if (facts.readinessProbe === false) recs.push("add a readiness probe");
  return { score, level, decision, holdAt: HOLD_AT(), reasons: reasons.sort((x, y) => y.points - x.points), recommendation: recs.join("; ") + "." };
}

/** From the cluster's incidents: how many of a workload's changes were followed by an incident within 2 h. */
export function changeHistory(sessions = [], rollouts = [], { workload, namespace, windowMin = 120 } = {}) {
  const mine = sessions.filter((s) => s.namespace === namespace && (s.target === workload || String(s.signature || "").endsWith(`:${workload}`)));
  const ids = [];
  let incidents = 0;
  for (const r of rollouts) {
    const t = Date.parse(r.at);
    const hit = mine.find((s) => { const d = Date.parse(s.detectedAt) - t; return d >= 0 && d <= windowMin * 60000; });
    if (hit) { incidents++; ids.push(hit.incidentNumber || hit.id); }
  }
  // Incidents whose RCA itself names a change on this workload count too.
  for (const s of mine) {
    if (ids.includes(s.incidentNumber || s.id)) continue;
    if ((s.rca?.changes || []).some((c) => c.onPath && c.minutesBefore != null && c.minutesBefore >= 0 && c.minutesBefore <= windowMin)) { incidents++; ids.push(s.incidentNumber || s.id); }
  }
  return { changes: Math.max(rollouts.length, incidents), incidents, incidentIds: ids };
}
