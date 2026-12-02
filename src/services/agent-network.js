/**
 * Agent network: TCS Agentic AI working with the agents of the tools around
 * it — ServiceNow, Git / Argo CD, Teams / Slack, and APM (Dynatrace, Datadog)
 * when configured. Each exchange for an incident is kept on the incident
 * (session.agentLog) and shown as one conversation.
 */

/** Who is connected (no secrets returned). */
export function agents(env = process.env, { gitConfigured = false, channels = [], mcpTools = null } = {}) {
  const ch = channels.filter((c) => c.enabled !== false);
  return [
    { id: "servicenow", name: "ServiceNow", role: "tickets, changes, problems, CMDB", connected: !!(env.SERVICENOW_INSTANCE && env.SERVICENOW_USERNAME), detail: env.SERVICENOW_INSTANCE ? hostOf(env.SERVICENOW_INSTANCE) : "not configured" },
    { id: "apm", name: env.DYNATRACE_URL ? "Dynatrace" : "Datadog", role: "user impact, traces, problems", connected: !!((env.DYNATRACE_URL && env.DYNATRACE_API_TOKEN) || (env.DATADOG_API_KEY && env.DATADOG_APP_KEY)), detail: env.DYNATRACE_URL ? hostOf(env.DYNATRACE_URL) : env.DATADOG_API_KEY ? (env.DATADOG_SITE || "datadoghq.com") : "set DYNATRACE_URL + DYNATRACE_API_TOKEN or DATADOG_API_KEY + DATADOG_APP_KEY" },
    { id: "self", name: "TCS Agentic AI", role: "detect · root cause · fix · verify", connected: true, detail: mcpTools ? `${mcpTools} MCP tools` : "MCP server" },
    { id: "git", name: "Git / Argo CD", role: "pull requests, GitOps syncs", connected: !!gitConfigured, detail: gitConfigured ? "GitHub / GitLab token set" : "set GITHUB_TOKEN or GITLAB_TOKEN" },
    { id: "chat", name: ch.some((c) => c.type === "teams") ? "Microsoft Teams" : ch.some((c) => c.type === "slack") ? "Slack" : "Teams / Slack", role: "people, approvals, war rooms", connected: ch.length > 0, detail: ch.length ? `${ch.length} channel${ch.length === 1 ? "" : "s"}` : "add a notification channel" },
  ];
}
const hostOf = (u) => { try { return new URL(/^https?:/.test(u) ? u : `https://${u}`).host; } catch { return String(u); } };

/** One line of the conversation. */
export function entry(from, to, text, result = null) {
  return { at: new Date().toISOString(), from, to, text: String(text).slice(0, 300), result: result ? String(result).slice(0, 300) : null };
}

/**
 * Ask the APM for the user impact of a workload (best effort, 8 s).
 * Dynatrace: open problems mentioning the workload. Datadog: recent events for the service.
 * → { text, source } | null
 */
export async function apmImpact({ target, namespace }, { env = process.env, fetchFn = fetch } = {}) {
  const ctl = AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined;
  try {
    if (env.DYNATRACE_URL && env.DYNATRACE_API_TOKEN) {
      const u = `${env.DYNATRACE_URL.replace(/\/+$/, "")}/api/v2/problems?from=now-2h&problemSelector=${encodeURIComponent('status("open")')}`;
      const r = await fetchFn(u, { headers: { Authorization: `Api-Token ${env.DYNATRACE_API_TOKEN}`, Accept: "application/json" }, signal: ctl });
      if (!r.ok) return { text: `Dynatrace answered ${r.status}`, source: "dynatrace" };
      const j = await r.json();
      const p = (j.problems || []).find((x) => JSON.stringify(x).includes(target));
      return p ? { text: `${p.title} · ${p.impactLevel || ""} impact${p.affectedEntities?.length ? ` · ${p.affectedEntities.length} entities` : ""}`, source: "dynatrace" } : { text: `no open problem mentions ${target}`, source: "dynatrace" };
    }
    if (env.DATADOG_API_KEY && env.DATADOG_APP_KEY) {
      const site = env.DATADOG_SITE || "datadoghq.com";
      const u = `https://api.${site}/api/v2/events?filter[query]=${encodeURIComponent(`service:${target} OR kube_namespace:${namespace}`)}&filter[from]=now-2h&page[limit]=5`;
      const r = await fetchFn(u, { headers: { "DD-API-KEY": env.DATADOG_API_KEY, "DD-APPLICATION-KEY": env.DATADOG_APP_KEY, Accept: "application/json" }, signal: ctl });
      if (!r.ok) return { text: `Datadog answered ${r.status}`, source: "datadog" };
      const j = await r.json();
      const n = (j.data || []).length;
      return { text: n ? `${n} event${n === 1 ? "" : "s"} for ${target} in the last 2 h: ${(j.data[0]?.attributes?.title || j.data[0]?.attributes?.message || "").slice(0, 120)}` : `no events for ${target} in the last 2 h`, source: "datadog" };
    }
  } catch (e) { return { text: `not reachable (${e.message})`, source: "apm" }; }
  return null;
}
