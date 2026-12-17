/**
 * Settings → Security API.
 *
 *   GET  /api/security/overview                 summary for the four sub-tabs
 *   GET  /api/security/checks                   last self-check (runs one if none)
 *   POST /api/security/check                    run the self-check now
 *   GET  /api/security/clusters                 Cluster trust cards
 *   POST /api/security/clusters/:name/mode      { mode: off|monitor|enforce }
 *   POST /api/security/clusters/:name/move      own credential + one-time code + commands
 *   POST /api/security/clusters/:name/rotate    new credential generation (no cut-off)
 *   POST /api/security/clusters/:name/revoke
 *   POST /api/security/clusters/:name/forget    a join that never connected
 *   POST /api/security/install                  Connect New Cluster: credential + join code
 *   GET  /api/security/credential/:name?code=   text/plain credential for `oc set data`
 *   GET  /api/security/events?type=             blocked | credentials | modes
 *   GET  /api/security/airs, PUT /api/security/airs, POST /api/security/airs/test
 *   POST /api/security/legacy-endpoints         { mode: monitor|enforce }
 *   GET  /api/security/agent                    (on a cluster agent) its login status
 *
 * Reads are open to any signed-in user; every change needs the Admin role
 * (routeGuard in auth.js). The credential download is the one route without a
 * login: it needs a single-use code bound to that cluster, and wrong codes are
 * rate-limited per client.
 */
import * as SEC from "./core.js";
import * as AIRS from "./airs.js";
import { agentSecurityStatus } from "./agent-gate.js";
import { agentInstallTarget } from "../../utils/generate-agent-yaml.js";

const DAY = 86400_000;

function httpError(res, sendJson, e) {
  sendJson(res, e.status || 500, { error: e.message || "Request failed" });
  return true;
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** Commands that move a cluster's agent onto its own credential. */
function moveCommands(hubUrl, name, code, platform) {
  const { ns, cli } = agentInstallTarget(platform || "openshift");
  const url = `${hubUrl.replace(/\/+$/, "")}/api/security/credential/${encodeURIComponent(name)}?code=${code}`;
  const set = cli === "oc"
    ? `oc -n ${ns} set data secret/agentic-ai-agent-secrets HUB_API_TOKEN="$(curl -fsSL ${shellQuote(url)})"`
    : `kubectl -n ${ns} patch secret agentic-ai-agent-secrets --type merge -p "{\\"stringData\\":{\\"HUB_API_TOKEN\\":\\"$(curl -fsSL ${shellQuote(url)})\\"}}"`;
  return { namespace: ns, commands: [set, `${cli} -n ${ns} rollout restart deploy/agentic-ai-agent`] };
}

function clusterCards(ctx) {
  const known = ctx.knownClusters();
  const seen = new Set();
  const out = [];
  for (const k of known) {
    const r = SEC.clusterRecord(k.name);
    const key = String(k.name).toLowerCase();
    seen.add(key);
    const extra = { platform: k.platform || r?.platform || null, status: k.status || null, lastHeartbeat: k.lastHeartbeat || null, version: k.version || null, source: k.source || null };
    if (r) out.push(SEC.publicClusterView(r, extra));
    else out.push({ name: k.name, credential: null, credentialInUse: "unknown", desiredMode: "monitor", agent: null, hub: { credCalls: 0, refused: 0 }, readiness: { ready: false, reason: "Waiting for this agent's first report" }, gateHours: SEC.gateHours(), ...extra });
  }
  for (const r of SEC.allClusterRecords()) {
    const key = String(r.name).toLowerCase().replace(/[^a-z0-9-]/g, "-");
    if (seen.has(String(r.name).toLowerCase()) || seen.has(key)) continue;
    if (!r.pendingJoin && !r.lastSeenAt) continue;
    out.push(SEC.publicClusterView(r, { platform: r.platform || null, status: r.lastSeenAt ? "not connected" : "waiting to join" }));
  }
  return out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

function overview(ctx) {
  const cards = clusterCards(ctx);
  const live = cards.filter((c) => !c.pendingJoin);
  const mode = (c) => c.agent?.mode || null;
  const { getLastResult } = _selfCheck || {};
  const last = getLastResult ? getLastResult() : null;
  return {
    keySource: SEC.keySource(),
    credentialsAvailable: SEC.canIssueCredentials(),
    gateHours: SEC.gateHours(),
    clusters: {
      total: live.length,
      enforce: live.filter((c) => mode(c) === "enforce").length,
      monitor: live.filter((c) => mode(c) === "monitor").length,
      off: live.filter((c) => mode(c) === "off").length,
      olderAgents: live.filter((c) => c.agent && !c.agent.authCapable).length + live.filter((c) => !c.agent).length,
      ownCredential: live.filter((c) => c.credentialInUse === "own").length,
      sharedToken: live.filter((c) => c.credentialInUse === "shared").length,
      pendingJoins: cards.filter((c) => c.pendingJoin).length,
    },
    blocked24h: SEC.countEvents(["blocked"], DAY),
    fallbacks24h: SEC.countEvents(["fallback"], DAY),
    ignored24h: SEC.countEvents(["ignored"], DAY),
    modelKey: "hub-only",
    legacy: { mode: SEC.legacyMode(), unsigned24h: SEC.legacyUnauthCount24h() },
    airs: AIRS.airsPublic(),
    selfCheck: last ? { ranAt: last.ranAt, nextRunAt: last.nextRunAt, summary: last.summary } : null,
  };
}

let _selfCheck = null;
async function selfCheck() {
  _selfCheck = _selfCheck || await import("./self-check.js");
  return _selfCheck;
}

export async function handleSecurityRoutes(req, res, url, ctx) {
  const { sendJson, readJsonBody } = ctx;
  const p = url.pathname;
  const m = req.method;
  const by = req.user?.name || null;

  // On a cluster agent only its own login status is served.
  if (ctx.MCP_MODE === "spoke") {
    if (p === "/api/security/agent" && m === "GET") { sendJson(res, 200, agentSecurityStatus()); return true; }
    sendJson(res, 404, { error: "Security settings are managed on the hub" });
    return true;
  }

  try {
    await SEC.initSecurity();

    // ── Credential download for `oc set data` (one-time code, no login) ──
    const credMatch = p.match(/^\/api\/security\/credential\/([^/]+)$/);
    if (credMatch && m === "GET") {
      const name = decodeURIComponent(credMatch[1]);
      const client = SEC.clientOf(req);
      if (SEC.codeAttemptsBlocked(client)) { sendJson(res, 429, { error: "Too many wrong codes; try again in 10 minutes" }); return true; }
      const grant = SEC.consumeCode(url.searchParams.get("code") || "", "credential", name, client);
      if (!grant) {
        SEC.recordEvent({ type: "blocked", title: "Blocked · credential download with a wrong or used code", detail: `cluster ${name}`, path: p, client });
        sendJson(res, 401, { error: "This code is wrong, expired or already used. Create a new one in Settings → Security → Cluster trust." });
        return true;
      }
      const cred = SEC.issueCredential(grant.cluster, grant.by);
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end(cred);
      return true;
    }

    if (p === "/api/security/overview" && m === "GET") { await selfCheck(); sendJson(res, 200, overview(ctx)); return true; }

    if (p === "/api/security/checks" && m === "GET") {
      const sc = await selfCheck();
      const last = sc.getLastResult() || await sc.runSelfCheck({ port: ctx.PORT, by: "first view" });
      sendJson(res, 200, last);
      return true;
    }
    if (p === "/api/security/check" && m === "POST") {
      const sc = await selfCheck();
      sendJson(res, 200, await sc.runSelfCheck({ port: ctx.PORT, by }));
      return true;
    }

    if (p === "/api/security/clusters" && m === "GET") {
      sendJson(res, 200, { clusters: clusterCards(ctx), gateHours: SEC.gateHours(), credentialsAvailable: SEC.canIssueCredentials() });
      return true;
    }

    const cm = p.match(/^\/api\/security\/clusters\/([^/]+)\/(mode|move|rotate|revoke|forget)$/);
    if (cm && m === "POST") {
      const name = decodeURIComponent(cm[1]);
      const action = cm[2];
      const known = ctx.knownClusters().find((k) => String(k.name).toLowerCase() === name.toLowerCase());
      if (action === "mode") {
        const body = await readJsonBody(req);
        const r = SEC.setDesiredMode(name, String(body?.mode || ""), by);
        sendJson(res, 200, { ok: true, cluster: SEC.publicClusterView(r), note: "The agent applies the new mode with its next heartbeat (within 30 s)." });
        return true;
      }
      if (action === "move" || action === "rotate") {
        if (!known && !SEC.clusterRecord(name)) { sendJson(res, 404, { error: "Unknown cluster" }); return true; }
        if (action === "rotate") SEC.rotateCredential(name, by);
        else SEC.issueCredential(name, by);
        const platform = known?.platform || SEC.clusterRecord(name)?.platform || "openshift";
        const code = SEC.createCode({ kind: "credential", cluster: name, platform, by });
        const { namespace, commands } = moveCommands(ctx.hubUrlFor(req), name, code.code, platform);
        sendJson(res, 200, {
          ok: true, cluster: name, code: code.code, expiresAt: code.expiresAt, ttlSeconds: code.ttlSeconds, namespace, commands,
          note: action === "rotate"
            ? "The previous credential keeps working until the hub sees the new one."
            : "The shared hub token keeps working until the hub sees this cluster's own credential. Nothing is cut off.",
        });
        return true;
      }
      if (action === "revoke") {
        if (!SEC.revokeCredential(name, by)) { sendJson(res, 404, { error: "This cluster has no credential of its own" }); return true; }
        sendJson(res, 200, { ok: true });
        return true;
      }
      if (action === "forget") {
        const r = SEC.clusterRecord(name);
        if (r?.lastSeenAt) { sendJson(res, 409, { error: "This cluster has connected; remove it from the cluster list instead" }); return true; }
        sendJson(res, 200, { ok: SEC.forgetCluster(name) });
        return true;
      }
    }

    // ── Connect New Cluster: the install file carries this cluster's credential ──
    if (p === "/api/security/install" && m === "POST") {
      const body = await readJsonBody(req);
      const clusterName = String(body?.clusterName || "").trim();
      if (!clusterName) { sendJson(res, 400, { error: "clusterName required" }); return true; }
      const platform = String(body?.platform || "openshift");
      const credential = SEC.issueCredential(clusterName, by);
      SEC.markPendingJoin(clusterName, platform);
      const code = SEC.createCode({ kind: "join", cluster: clusterName, platform, allowActions: !!body?.allowActions, apiUrl: body?.apiUrl || "", by });
      const { cli } = agentInstallTarget(platform);
      const hubUrl = ctx.hubUrlFor(req).replace(/\/+$/, "");
      sendJson(res, 200, {
        ok: true,
        code: code.code,
        expiresAt: code.expiresAt,
        ttlSeconds: code.ttlSeconds,
        // The cluster's own credential, for the Copy YAML / Download buttons.
        // It works for this cluster's agent endpoints only.
        credential,
        curl: `curl -fsSL "${hubUrl}/api/agent/yaml/${encodeURIComponent(clusterName)}?code=${code.code}" | ${cli} apply -f -`,
      });
      return true;
    }

    if (p === "/api/security/events" && m === "GET") {
      const type = url.searchParams.get("type") || undefined;
      const limit = Math.min(400, Math.max(1, Number(url.searchParams.get("limit")) || 100));
      sendJson(res, 200, { events: SEC.listEvents({ type, limit }) });
      return true;
    }

    if (p === "/api/security/airs") {
      if (m === "GET") { sendJson(res, 200, AIRS.airsPublic()); return true; }
      if (m === "PUT" || m === "POST") {
        const body = await readJsonBody(req);
        sendJson(res, 200, await AIRS.saveAirs(body || {}, by));
        return true;
      }
    }
    if (p === "/api/security/airs/test" && m === "POST") {
      sendJson(res, 200, await AIRS.testAirs());
      return true;
    }

    if (p === "/api/security/legacy-endpoints" && m === "POST") {
      const body = await readJsonBody(req);
      SEC.setLegacyMode(String(body?.mode || ""), by);
      sendJson(res, 200, { ok: true, legacy: { mode: SEC.legacyMode(), unsigned24h: SEC.legacyUnauthCount24h() } });
      return true;
    }

    if (p === "/api/security/agent") { sendJson(res, 404, { error: "This is the hub; open Settings → Security → Cluster trust" }); return true; }

    return false;
  } catch (e) {
    return httpError(res, sendJson, e);
  }
}
