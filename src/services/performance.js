/**
 * Automation → Performance: how well the zero-touch system works on a cluster.
 * Pure: the hub passes the sessions, the RCA rating, the auto-remediation
 * stats / trust and the prediction record.
 */
const DAY = 86400000;
const t = (x) => (x ? Date.parse(x) : NaN);
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const TRUST_LABEL = { shadow: "watching only", suggest: "needs approval", auto: "automatic" };

export function performance({ sessions = [], rca = null, ar = null, trust = {}, fixTypes = {}, forecast = null, days = 30, now = Date.now() } = {}) {
  const since = now - days * DAY, before = since - days * DAY;
  const inRange = (s, a, b) => { const d = t(s.detectedAt); return d >= a && d < b; };
  const cur = sessions.filter((s) => inRange(s, since, now + 1));
  const prev = sessions.filter((s) => inRange(s, before, since));
  const ttf = (list) => median(list.filter((s) => s.resolvedAt && !s.expired).map((s) => (t(s.resolvedAt) - t(s.detectedAt)) / 60000));
  const autoFixed = cur.filter((s) => s.autoApproved && s.verification?.ok);
  const undone = cur.filter((s) => s.autoApproved && ((s.history || []).some((h) => h.to === "rolled_back") || s.reverted));
  // Weekly: incidents and how they ended.
  const weeks = [];
  for (let i = Math.ceil(days / 7) - 1; i >= 0; i--) {
    const a = now - (i + 1) * 7 * DAY, b = now - i * 7 * DAY;
    const w = sessions.filter((s) => inRange(s, a, b));
    weeks.push({ from: new Date(a).toISOString().slice(0, 10), incidents: w.length,
      auto: w.filter((s) => s.autoApproved && s.verification?.ok).length,
      self: w.filter((s) => s.selfHealed && !s.expired).length,
      person: w.filter((s) => s.resolvedAt && !s.autoApproved && !s.selfHealed).length,
      open: w.filter((s) => !s.resolvedAt).length });
  }
  // The agents' last full run.
  const last = [...cur].filter((s) => (s.agentLog || []).length).sort((a, b) => t(b.detectedAt) - t(a.detectedAt))[0];
  const chain = last ? {
    id: last.id, title: last.title,
    steps: [...new Set(last.agentLog.flatMap((l) => [l.from, l.to]))].slice(0, 10),
    count: last.agentLog.length,
    people: new Set(last.agentLog.filter((l) => !/TCS Agentic AI|policy|ServiceNow|Teams|Git|Argo|Dynatrace|Datadog|Ops Twin|Verifier/i.test(l.from)).map((l) => l.from)).size,
  } : null;
  return {
    days,
    kpis: {
      rcaPct: rca?.rated ? Math.round(rca.accuracy) : null, rcaRight: rca?.right ?? 0, rcaRated: rca?.rated ?? 0,
      autoFixed: autoFixed.length, undone: undone.length,
      prevented: forecast?.prevented ?? 0, predictionPct: forecast?.pct ?? null,
      ttfMin: ttf(cur), ttfPrevMin: ttf(prev),
      incidents: cur.length, selfHealed: cur.filter((s) => s.selfHealed && !s.expired).length,
      heldForApproval: ar?.held ?? 0, verifiedFirstTimePct: ar?.verifiedFirstTimePct ?? null,
    },
    weeks,
    trust: Object.entries(trust).map(([id, x]) => ({ id, label: fixTypes[id]?.label || id, trust: x.trust, trustLabel: TRUST_LABEL[x.trust] || x.trust, verified: x.verified, total: x.total, rollbacks: x.rollbacks, streak: x.streak, needed: x.needed, next: x.next, readyToPromote: x.readyToPromote })),
    chain,
  };
}
