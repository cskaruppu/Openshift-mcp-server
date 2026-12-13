/**
 * Questions answered by following links in a cluster's knowledge graph.
 * Pure functions of a Graph. Every answer carries the path it was found on, so
 * the screen can show the evidence, not just the verdict.
 */
import { id } from "./graph.js";

/* ───────────────────────────── RBAC helpers ───────────────────────────── */

const has = (list, x) => (list || []).includes("*") || (list || []).includes(x);

/** Does a role's rule set allow verb on resource? "*"/"*" means full control. */
export function allows(rules = [], verb, resource) {
  return rules.some((r) => {
    if ((r.n || []).length) return false; // limited to named objects
    if (verb === "*" && resource === "*") return (r.v || []).includes("*") && (r.r || []).includes("*");
    return has(r.v, verb) && (has(r.r, resource) || (r.r || []).includes(`${resource}/*`));
  });
}

/** Every grant a subject holds: [{ binding, role, scope }]. */
function grantsOf(g, subjectKey) {
  const out = [];
  for (const e of g.out(subjectKey, "BOUND_TO")) {
    const b = g.get(e.to);
    for (const r of g.out(e.to, "GRANTS")) out.push({ binding: b, role: g.get(r.to), scope: b.props.scope });
  }
  return out;
}

const inScope = (scope, ns) => scope === "*" || !ns || scope === ns;

/** The user plus the groups they are in (and the groups every signed-in user is in). */
function identitiesOf(g, user) {
  const u = id("User", user);
  const list = [{ key: u, via: null }];
  for (const e of g.in(u, "HAS_MEMBER")) list.push({ key: e.from, via: g.get(e.from) });
  for (const name of ["system:authenticated", "system:authenticated:oauth"]) {
    const k = id("Group", name);
    if (g.get(k)) list.push({ key: k, via: g.get(k) });
  }
  return list;
}

const step = (n, sub, level = "n") => ({ id: n.id, kind: n.kind, name: n.name, ns: n.ns || "", sub, level });
const bindingSub = (b) => `${b.props.bindingKind}${b.props.scope === "*" ? "" : ` · ns ${b.props.scope}`}`;
const roleSub = (r, full) => (full ? "all verbs, all resources" : r.props.cluster ? "ClusterRole" : "Role");

/* ───────────────────────────── Access paths ───────────────────────────── */

/**
 * Every route by which `user` can do `verb` on `resource` (in `namespace`).
 * verb/resource "*" asks "why does this person have full control?".
 */
export function accessPaths(g, { user, verb = "*", resource = "*", namespace = null, limit = 25 } = {}) {
  if (!user) throw Object.assign(new Error("Say whose access to explain"), { status: 400 });
  const full = verb === "*" && resource === "*";
  const result = {
    id: "result", kind: "Result", name: full ? "Full control" : `Can ${verb} ${resource}`,
    sub: namespace ? `in ${namespace}` : full ? "all namespaces" : "in any namespace", level: "r",
  };
  const paths = [];
  const seen = new Set();
  const push = (kind, steps) => {
    const key = steps.map((s) => s.id).join(">");
    if (seen.has(key) || paths.length >= limit) return;
    seen.add(key);
    paths.push({ kind, steps: [...steps, result] });
  };
  const userNode = g.get(id("User", user)) || { id: id("User", user), kind: "User", name: user, ns: "", props: {} };
  const head = step(userNode, "User", "b");

  for (const who of identitiesOf(g, user)) {
    const pre = who.via ? [head, step(who.via, `Group · ${g.out(who.key, "HAS_MEMBER").length} members`)] : [head];
    for (const gr of grantsOf(g, who.key)) {
      const rules = gr.role?.props.rules || [];
      // 1. direct
      if (inScope(gr.scope, namespace) && allows(rules, verb, resource)) {
        push("direct", [...pre, step(gr.binding, bindingSub(gr.binding), "r"), step(gr.role, roleSub(gr.role, allows(rules, "*", "*")), "r")]);
        continue; // this grant already answers it: indirect routes through it add nothing
      }
      // 2. impersonation: acting as anyone
      if (allows(rules, "impersonate", "users") || allows(rules, "impersonate", "serviceaccounts") || allows(rules, "impersonate", "groups")) {
        push("hidden", [...pre, step(gr.binding, bindingSub(gr.binding)), { id: `imp:${gr.role.id}`, kind: "Step", name: "can impersonate", sub: "act as any user or account", level: "a" }]);
      }
      // 3. granting itself roles
      if (gr.scope === "*" && (allows(rules, "bind", "clusterroles") || allows(rules, "escalate", "clusterroles") || allows(rules, "create", "clusterrolebindings"))) {
        push("hidden", [...pre, step(gr.binding, bindingSub(gr.binding)), { id: `bind:${gr.role.id}`, kind: "Step", name: "can grant roles", sub: "bind or escalate cluster roles", level: "a" }]);
      }
      // 4. through a pod: whoever can create pods in X can run as any service account in X
      if (allows(rules, "create", "pods")) {
        const sas = g.ofKind("ServiceAccount").filter((s) => gr.scope === "*" || s.ns === gr.scope);
        for (const sa of sas) {
          for (const sg of grantsOf(g, sa.id)) {
            if (!inScope(sg.scope, namespace) || !allows(sg.role?.props.rules || [], verb, resource)) continue;
            push("hidden", [...pre, step(gr.binding, bindingSub(gr.binding)),
              { id: `pods:${sa.ns}`, kind: "Step", name: "can create pods", sub: `runs as any SA in ${sa.ns}`, level: "a" },
              step(sa, "ServiceAccount", "r"), step(sg.role, roleSub(sg.role, allows(sg.role.props.rules, "*", "*")), "r")]);
          }
        }
      }
    }
  }
  paths.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "direct" ? -1 : 1));
  return {
    user, question: { verb, resource, namespace }, paths,
    direct: paths.filter((p) => p.kind === "direct").length, hidden: paths.filter((p) => p.kind === "hidden").length,
    groups: identitiesOf(g, user).filter((x) => x.via).map((x) => x.via.name),
  };
}

/** Everyone (users, groups, service accounts) bound to a role that allows it. Direct grants only. */
export function whoCan(g, { verb, resource, namespace = null } = {}) {
  const out = [];
  for (const b of g.ofKind("Binding")) {
    if (!inScope(b.props.scope, namespace)) continue;
    for (const r of g.out(b.id, "GRANTS")) {
      const role = g.get(r.to);
      if (!allows(role?.props.rules || [], verb, resource)) continue;
      for (const s of g.in(b.id, "BOUND_TO")) {
        const subj = g.get(s.from);
        const members = subj.kind === "Group" ? g.out(subj.id, "HAS_MEMBER").map((m) => g.get(m.to).name) : [];
        out.push({ kind: subj.kind, name: subj.name, ns: subj.ns, binding: b.name, role: role.name, scope: b.props.scope, members });
      }
    }
  }
  return out;
}

/** People who reach full control ONLY through a service account in a namespace where they can create pods. */
export function hiddenAdmins(g) {
  const adminSas = g.ofKind("ServiceAccount").filter((sa) => grantsOf(g, sa.id).some((gr) => gr.scope === "*" && allows(gr.role?.props.rules || [], "*", "*")));
  const out = [];
  for (const u of g.ofKind("User")) {
    const ids = identitiesOf(g, u.name);
    const grants = ids.flatMap((w) => grantsOf(g, w.key));
    if (grants.some((gr) => gr.scope === "*" && allows(gr.role?.props.rules || [], "*", "*"))) continue;
    for (const sa of adminSas) {
      const via = grants.find((gr) => (gr.scope === "*" || gr.scope === sa.ns) && allows(gr.role?.props.rules || [], "create", "pods"));
      if (via) out.push({ user: u.name, serviceAccount: `${sa.ns}/${sa.name}`, through: via.binding.name, namespace: sa.ns });
    }
  }
  return out;
}

/** Service accounts with full control or cluster-wide secret read. */
export function powerfulServiceAccounts(g) {
  return g.ofKind("ServiceAccount").map((sa) => {
    const grants = grantsOf(g, sa.id);
    const admin = grants.some((gr) => gr.scope === "*" && allows(gr.role?.props.rules || [], "*", "*"));
    const secrets = grants.some((gr) => gr.scope === "*" && (allows(gr.role?.props.rules || [], "get", "secrets") || allows(gr.role?.props.rules || [], "list", "secrets")));
    return { name: sa.name, ns: sa.ns, admin, secretsClusterWide: secrets, pods: g.in(sa.id, "RUNS_AS").length, roles: grants.map((x) => x.role?.name) };
  }).filter((x) => (x.admin || x.secretsClusterWide) && !/^(openshift|kube-)/.test(x.ns));
}

/* ───────────────────────────── Blast radius ───────────────────────────── */

const RANK = { ok: 0, degraded: 1, brief: 2, down: 3 };
const worst = (a, b) => (RANK[b] > RANK[a] ? b : a);
const STATE_TEXT = { down: "goes down", brief: "down ~2 min, reschedules", degraded: "degraded", ok: "not affected" };

/** What breaks if a node goes down, followed to the business service. */
export function blastRadius(g, { node, includeSystem = false } = {}) {
  const nKey = id("Node", node);
  if (!g.get(nKey)) throw Object.assign(new Error(`No node called ${node}`), { status: 404 });
  const lost = new Set(g.in(nKey, "RUNS_ON").map((e) => e.from));
  const cantMove = new Set();
  for (const pk of lost) {
    for (const c of g.out(pk, "CLAIMS")) for (const v of g.out(c.to, "BOUND_TO")) {
      const pv = g.get(v.to), pvc = g.get(c.to);
      const rwo = !(pvc.props.accessModes || []).some((m) => m === "ReadWriteMany");
      if (pv.props.pinnedNode === node || (pv.props.local && rwo)) cantMove.add(pk);
    }
  }

  const workloads = new Map(); // wKey → { lost, total, cantMove }
  for (const pk of lost) {
    const w = g.out(pk, "PART_OF")[0];
    if (!w) continue;
    const wn = g.get(w.to);
    if (wn.props.workloadKind === "DaemonSet" || (!includeSystem && wn.props.system)) continue;
    if (!workloads.has(w.to)) {
      const all = g.in(w.to, "PART_OF").map((e) => e.from);
      workloads.set(w.to, { node: wn, lost: 0, total: all.length, cantMove: false, pods: [] });
    }
    const st = workloads.get(w.to);
    st.lost++; st.pods.push(pk);
    if (cantMove.has(pk)) st.cantMove = true;
  }
  const wState = (st) => (st.cantMove && st.lost === st.total ? "down" : st.lost === st.total ? "brief" : st.cantMove ? "degraded" : "degraded");

  const pods = [], services = new Map(), apps = new Map(), biz = new Map(), links = [];
  for (const [wKey, st] of workloads) {
    const state = wState(st);
    const pk = st.pods[0];
    const pn = g.get(pk);
    pods.push({ id: wKey, name: st.node.name, ns: st.node.ns, pod: pn.name, lost: st.lost, total: st.total, state, cantMove: st.cantMove,
      sub: st.cantMove ? `${st.lost} of ${st.total} · storage on node` : `${st.lost} of ${st.total} replica${st.total === 1 ? "" : "s"}` });
    links.push({ from: nKey, to: wKey });
    const svcKeys = new Set();
    for (const p of st.pods) for (const e of g.in(p, "SELECTS")) svcKeys.add(e.from);
    for (const sk of svcKeys) {
      const sn = g.get(sk);
      const cur = services.get(sk) || { id: sk, name: sn.name, ns: sn.ns, state: "ok" };
      cur.state = worst(cur.state, state);
      services.set(sk, cur);
      links.push({ from: wKey, to: sk });
    }
    const app = g.out(wKey, "PART_OF")[0];
    if (app) {
      const an = g.get(app.to);
      const cur = apps.get(app.to) || { id: app.to, name: an.name, ns: an.ns, state: "ok", because: [] };
      cur.state = worst(cur.state, state);
      cur.because.push(`${st.node.name} ${STATE_TEXT[state]}`);
      apps.set(app.to, cur);
      for (const sk of svcKeys) links.push({ from: sk, to: app.to });
      if (!svcKeys.size) links.push({ from: wKey, to: app.to });
      for (const b of g.out(app.to, "SUPPORTS")) {
        const bn = g.get(b.to);
        const cb = biz.get(b.to) || { id: b.to, name: bn.name, tier: bn.props.tier, state: "ok", path: null };
        if (RANK[state] > RANK[cb.state] || !cb.path) {
          const svc = [...svcKeys][0];
          cb.path = [node, st.node.name, svc ? g.get(svc).name : null, an.name, bn.name].filter(Boolean);
        }
        cb.state = worst(cb.state, state);
        biz.set(b.to, cb);
        links.push({ from: app.to, to: b.to });
      }
    }
  }

  const suggestions = [];
  for (const [wKey, st] of workloads) {
    if (st.cantMove) suggestions.push({ level: "crit", title: `${st.node.name}: ${st.total === 1 ? "one replica" : `${st.lost} of ${st.total} replicas`}, storage on ${node}`, text: "Its volume can't follow the pod to another node. Add a replica with its own volume, or move the data to storage every node can reach.", workload: wKey });
    else if (st.total > 1 && st.lost === st.total) suggestions.push({ level: "warn", title: `${st.node.name}: all ${st.total} replicas on ${node}`, text: "Add a topology spread rule so one node never holds every replica.", workload: wKey, fix: "spread" });
  }
  const bizList = [...biz.values()];
  const t1 = bizList.filter((b) => b.tier === 1 && b.state !== "ok");
  const risk = Math.min(100, t1.filter((b) => ["down", "brief"].includes(b.state)).length * 30 + t1.filter((b) => b.state === "degraded").length * 15
    + [...apps.values()].filter((a) => a.state === "down").length * 12 + [...apps.values()].filter((a) => a.state !== "down").length * 4);
  return {
    subject: { kind: "Node", name: node },
    columns: {
      node: { id: nKey, name: node },
      pods: pods.sort((a, b) => RANK[b.state] - RANK[a.state]),
      services: [...services.values()], apps: [...apps.values()], business: bizList,
    },
    links, suggestions,
    kpis: { tier1Affected: t1.length, businessAffected: bizList.length, appsAffected: apps.size, podsToMove: [...lost].filter((p) => !cantMove.has(p)).length, cannotMove: cantMove.size, risk },
    stateText: STATE_TEXT,
    note: bizList.length ? null : "No business service labels found: add tcs.com/business-service and tcs.com/tier to workloads or namespaces to see business impact.",
  };
}

/* ───────────────────────────── Attack paths ───────────────────────────── */

/** Which vulnerable workloads an attacker can reach from outside, and what they could get to. */
export function attackPaths(g, { includeSystem = false, kev = null } = {}) {
  const internet = id("Internet", "internet");
  const crown = new Set(g.ofKind("Namespace").filter((n) => n.props.dataClass).map((n) => n.name));
  const findings = new Map(); // workload → finding
  const allCves = new Set();
  for (const pod of g.ofKind("Pod")) {
    if (!includeSystem && /^(openshift|kube-)/.test(pod.ns)) continue;
    const cves = [];
    for (const im of g.out(pod.id, "RUNS_IMAGE")) for (const c of g.out(im.to, "HAS_CVE")) {
      const cn = g.get(c.to);
      const isKev = cn.props.kev || (kev && kev.has(cn.name.toUpperCase()));
      cves.push({ id: cn.name, severity: cn.props.severity, cvss: cn.props.cvss, kev: !!isKev, pkg: c.props?.pkg || null, fixed: c.props?.fixed || null, image: g.get(im.to).name });
      if (cn.props.severity === "critical") allCves.add(cn.name);
    }
    if (!cves.length) continue;
    const w = g.out(pod.id, "PART_OF")[0];
    const wKey = w?.to || pod.id;
    if (findings.has(wKey)) continue;
    // Entry: a Route/Ingress/LoadBalancer to a Service that selects this pod.
    const entries = [];
    for (const s of g.in(pod.id, "SELECTS")) {
      const svc = g.get(s.from);
      if (g.in(s.from, "REACHES").some((e) => e.from === internet)) entries.push({ kind: "Service", name: svc.name, sub: svc.props.type });
      for (const r of g.in(s.from, "TO")) if (g.in(r.from, "REACHES").some((e) => e.from === internet)) entries.push({ kind: "Route", name: g.get(r.from).props.host || g.get(r.from).name, sub: "Route" });
    }
    const exposed = entries.length > 0 && !pod.props.ingressDenied;
    // Identity and what it can read.
    const sa = g.out(pod.id, "RUNS_AS")[0];
    const saNode = sa ? g.get(sa.to) : null;
    const access = [];
    for (const m of g.out(pod.id, "MOUNTS")) { const s = g.get(m.to); access.push({ kind: "Secret", name: s.name, ns: s.ns, how: "mounted" }); }
    if (saNode) for (const gr of grantsOf(g, saNode.id)) {
      const rules = gr.role?.props.rules || [];
      if (allows(rules, "get", "secrets") || allows(rules, "list", "secrets")) access.push({ kind: "Secrets", name: gr.scope === "*" ? "all secrets" : `secrets in ${gr.scope}`, ns: gr.scope, how: `${gr.role.name} via ${gr.binding.name}` });
    }
    const targets = new Set();
    for (const a of access) {
      if (a.ns === "*") crown.forEach((n) => targets.add(n));
      else if (crown.has(a.ns)) targets.add(a.ns);
    }
    const reachesData = targets.size > 0;
    const anyKev = cves.some((c) => c.kev);
    const tier = exposed && (reachesData || anyKev) ? "fix-now" : exposed ? "this-week" : "planned";
    cves.sort((a, b) => (b.cvss || 0) - (a.cvss || 0));
    const steps = [
      { id: "internet", kind: "Internet", name: "Internet", sub: exposed ? "public" : "no Route", level: exposed ? "r" : "n" },
      entries[0] ? { id: `e:${wKey}`, kind: entries[0].kind, name: entries[0].name, sub: entries[0].sub === "Route" ? "Route" : `Service · ${entries[0].sub}`, level: exposed ? "r" : "n" } : { id: `e:${wKey}`, kind: "Service", name: "internal only", sub: "no Route or LoadBalancer", level: "n" },
      { id: wKey, kind: "Workload", name: g.get(wKey)?.name || pod.name, sub: `${cves[0].id} · ${cves[0].pkg || "image"}`, level: tier === "fix-now" ? "r" : "a" },
      saNode ? { id: saNode.id, kind: "ServiceAccount", name: saNode.name, sub: access.length ? `${access.length} secret grant${access.length === 1 ? "" : "s"}` : "no secret access", level: reachesData ? "r" : "n" } : null,
      access[0] ? { id: `a:${wKey}`, kind: "Secret", name: access[0].name, sub: access[0].how, level: reachesData ? "r" : "n" } : null,
      reachesData ? { id: `t:${wKey}`, kind: "Data", name: [...targets][0], sub: `${g.get(id("Namespace", [...targets][0]))?.props.dataClass?.toUpperCase() || "data"} namespace`, level: "r" } : null,
    ].filter(Boolean);
    findings.set(wKey, {
      workload: g.get(wKey)?.name || pod.name, ns: pod.ns, cves: cves.slice(0, 5), cveCount: cves.length, maxCvss: cves[0].cvss, kev: anyKev,
      exposed, entries, serviceAccount: saNode ? `${saNode.ns}/${saNode.name}` : null, access, dataTargets: [...targets], reachesData,
      egressDenied: !!pod.props.egressDenied, tier, steps,
      fix: tier === "fix-now" ? (reachesData ? `Cut the path now: remove secret read from ${saNode?.name || "the service account"} (or block the Route), then patch ${cves[0].pkg || "the image"}.` : `Patch ${cves[0].pkg || "the image"} first: it is reachable and the CVE is known to be exploited.`) : null,
    });
  }
  const list = [...findings.values()].sort((a, b) => ["fix-now", "this-week", "planned"].indexOf(a.tier) - ["fix-now", "this-week", "planned"].indexOf(b.tier) || (b.maxCvss || 0) - (a.maxCvss || 0));
  const urgent = list.filter((f) => f.tier === "fix-now").length;
  return {
    findings: list,
    kpis: { criticalCves: allCves.size, vulnerableWorkloads: list.length, exploitable: urgent, thisWeek: list.filter((f) => f.tier === "this-week").length, avoidedPct: list.length ? Math.round((1 - urgent / list.length) * 100) : 0, crownJewels: crown.size },
    note: crown.size ? null : "No namespaces are marked as holding sensitive data: label them tcs.com/data-class=pci|pii|customer to see which paths reach data.",
  };
}

/* ───────────────────────────── AI bill of materials ───────────────────────────── */

export function aiBom(g, { model = null, callers = null } = {}) {
  const isvcs = g.ofKind("InferenceService").filter((s) => s.props.namespace || g.out(s.id, "SERVES").length);
  const gpuNodes = new Map();
  const per = isvcs.map((s) => {
    const pods = g.in(s.id, "SERVES_FOR").map((e) => e.from);
    const nodes = [...new Set(pods.flatMap((p) => g.out(p, "RUNS_ON").map((e) => e.to)))];
    for (const n of nodes) { if (!gpuNodes.has(n)) gpuNodes.set(n, new Set()); gpuNodes.get(n).add(s.name); }
    const m = g.out(s.id, "SERVES")[0];
    const mn = m ? g.get(m.to) : null;
    const data = mn ? g.out(mn.id, "USES_DATA").map((e) => g.get(e.to)) : [];
    const apps = g.in(s.id, "CALLS_MODEL").map((e) => g.get(e.from));
    const extra = (callers && callers[s.name]) || [];
    return { isvc: s, model: mn, pods, nodes, data, apps, extra };
  });
  const spof = [...gpuNodes.entries()].filter(([n, set]) => [...set].some((name) => { const p = per.find((x) => x.isvc.name === name); return p && p.nodes.length === 1 && p.nodes[0] === n; }))
    .map(([n, set]) => ({ node: g.get(n).name, models: [...set] }));
  const sel = per.find((p) => p.isvc.name === model || p.model?.name === model) || per[0] || null;
  const checklist = sel ? [
    { id: "card", label: "Model card and licence", detail: sel.isvc.props.licence || sel.isvc.props.modelCard || "add annotations tcs.com/model-card and tcs.com/licence", ok: !!(sel.isvc.props.licence && sel.isvc.props.modelCard) ? "ok" : sel.isvc.props.licence || sel.isvc.props.modelCard ? "gap" : "missing" },
    { id: "training", label: "Training and fine-tune data", detail: sel.isvc.props.trainingData || "add annotation tcs.com/training-data", ok: sel.isvc.props.trainingData ? "ok" : "missing" },
    { id: "rag", label: "Data sources documented", detail: sel.data.length ? sel.data.map((d) => `${d.name}${d.props.owner ? "" : ": owner missing"}`).join(" · ") : "none declared (tcs.com/data-sources)", ok: !sel.data.length ? "missing" : sel.data.every((d) => d.props.owner) ? "ok" : "gap" },
    { id: "callers", label: "Who can call it", detail: `${sel.apps.length + sel.extra.length} app${sel.apps.length + sel.extra.length === 1 ? "" : "s"}${sel.isvc.props.url ? "" : " · no external URL"}`, ok: sel.apps.length + sel.extra.length ? "ok" : "gap" },
    { id: "risk", label: "Risk class (EU AI Act)", detail: sel.isvc.props.riskClass || "add annotation tcs.com/risk-class", ok: sel.isvc.props.riskClass ? "ok" : "missing" },
    { id: "oversight", label: "Human oversight", detail: sel.isvc.props.oversight || "add annotation tcs.com/human-oversight", ok: sel.isvc.props.oversight ? "ok" : "missing" },
  ] : [];
  return {
    models: per.map((p) => ({ isvc: p.isvc.name, namespace: p.isvc.props.namespace, model: p.model?.name || null, version: p.model?.props.version || null, ready: p.isvc.props.ready, replicas: p.pods.length,
      nodes: p.nodes.map((n) => g.get(n).name), apps: [...p.apps.map((a) => ({ name: a.name, ns: a.ns, owner: a.props.owner })), ...p.extra], data: p.data.map((d) => ({ name: d.name, owner: d.props.owner })) })),
    gpuNodes: [...gpuNodes.keys()].map((n) => ({ name: g.get(n).name, gpus: g.get(n).props.gpus, product: g.get(n).props.gpuProduct, models: [...gpuNodes.get(n)] })),
    selected: sel ? sel.isvc.name : null, checklist, spof,
    kpis: { models: per.length, gpuNodes: gpuNodes.size, appsOnSelected: sel ? sel.apps.length + sel.extra.length : 0, evidence: `${checklist.filter((c) => c.ok === "ok").length} / ${checklist.length}` },
  };
}

/* ───────────────────────────── Move groups (VM migration) ───────────────────────────── */

/**
 * VMs that talk to each other, grouped so each migration wave moves a whole
 * application. flows: [{ src, dst, bytes }] (per day); vms: [{ name, diskGB?, app? }].
 * Weighted label propagation; deterministic (sorted order, ties to the smaller label).
 */
export function moveGroups({ flows = [], vms = [], minBytes = 1_000_000 } = {}) {
  const known = new Set(vms.map((v) => v.name));
  const useKnown = known.size > 0;
  const w = new Map(); // a → Map(b → bytes)
  const add = (a, b, x) => { if (!w.has(a)) w.set(a, new Map()); w.get(a).set(b, (w.get(a).get(b) || 0) + x); };
  const external = new Map();
  for (const f of flows) {
    const a = String(f.src || "").trim(), b = String(f.dst || "").trim(), x = Number(f.bytes) || 0;
    if (!a || !b || a === b || x < minBytes) continue;
    const ka = !useKnown || known.has(a), kb = !useKnown || known.has(b);
    if (ka && kb) { add(a, b, x); add(b, a, x); }
    else if (ka || kb) { const vm = ka ? a : b, ext = ka ? b : a; if (!external.has(ext)) external.set(ext, new Set()); external.get(ext).add(vm); }
  }
  const names = [...new Set([...known, ...w.keys()])].sort();
  const label = new Map(names.map((n) => [n, n]));
  for (let it = 0; it < 30; it++) {
    let changed = false;
    for (const n of names) {
      const score = new Map();
      for (const [m, x] of w.get(n) || []) score.set(label.get(m), (score.get(label.get(m)) || 0) + x);
      if (!score.size) continue;
      let best = label.get(n), bestScore = -1;
      for (const [l, s] of [...score.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (s > bestScore) { best = l; bestScore = s; }
      if (best !== label.get(n)) { label.set(n, best); changed = true; }
    }
    if (!changed) break;
  }
  const groupsMap = new Map();
  for (const n of names) { const l = label.get(n); if (!groupsMap.has(l)) groupsMap.set(l, []); groupsMap.get(l).push(n); }
  const vmInfo = new Map(vms.map((v) => [v.name, v]));
  let groups = [...groupsMap.values()].map((members) => {
    const apps = members.map((m) => vmInfo.get(m)?.app).filter(Boolean);
    const common = apps.length ? apps.sort((a, b) => apps.filter((x) => x === b).length - apps.filter((x) => x === a).length)[0] : null;
    const hub = [...members].sort((a, b) => [...(w.get(b) || new Map()).values()].reduce((s, x) => s + x, 0) - [...(w.get(a) || new Map()).values()].reduce((s, x) => s + x, 0))[0];
    const diskGB = members.reduce((s, m) => s + (Number(vmInfo.get(m)?.diskGB) || 0), 0);
    return { members: members.sort(), name: common || `Group around ${hub}`, diskGB };
  });
  const groupOf = new Map();
  groups.forEach((gr, i) => gr.members.forEach((m) => groupOf.set(m, i)));
  const cross = [];
  for (const [a, nb] of w) for (const [b, x] of nb) if (a < b && groupOf.get(a) !== groupOf.get(b)) cross.push({ a, b, bytes: x, groups: [groupOf.get(a), groupOf.get(b)] });
  const blockers = [];
  for (const n of names) {
    const nb = w.get(n);
    if (!nb) continue;
    const total = [...nb.values()].reduce((s, x) => s + x, 0);
    const outside = [...nb.entries()].filter(([m]) => groupOf.get(m) !== groupOf.get(n));
    const out = outside.reduce((s, [, x]) => s + x, 0);
    if (outside.length && out / total >= 0.25) blockers.push({ vm: n, group: groupOf.get(n), usedBy: [...new Set(outside.map(([m]) => groupOf.get(m)))], share: Math.round((out / total) * 100) });
  }
  // Waves: fewest dependencies on other groups first, then smallest.
  const deps = (i) => cross.filter((c) => c.groups.includes(i)).length;
  const order = groups.map((_, i) => i).sort((a, b) => deps(a) - deps(b) || groups[a].members.length - groups[b].members.length);
  const waveOf = new Map(order.map((gi, k) => [gi, k + 1]));
  groups = groups.map((gr, i) => ({ ...gr, index: i, wave: waveOf.get(i), dependsOn: [...new Set(cross.filter((c) => c.groups.includes(i)).map((c) => c.groups.find((x) => x !== i)))],
    downtimeMin: gr.diskGB ? Math.round(10 + (gr.diskGB / 1000) * 60) : null, blockers: blockers.filter((b) => b.group === i).map((b) => b.vm) }))
    .sort((a, b) => a.wave - b.wave);
  return {
    groups, cross, blockers,
    external: [...external.entries()].map(([host, users]) => ({ host, usedBy: [...users].sort(), groups: [...new Set([...users].map((u) => groupOf.get(u)).filter((x) => x != null))] })),
    kpis: { vms: names.length, groups: groups.length, crossing: cross.length, external: external.size, downtimeMin: groups.reduce((s, gr) => s + (gr.downtimeMin || 0), 0) || null },
  };
}

/**
 * What depends on a workload, and what it uses — for an incident's "What
 * depends on it". upstream: who reaches it (internet → route → service);
 * app / business service / models; downstream: volumes it claims.
 */
export function dependsOn(g, { ns, name } = {}) {
  const wKey = id("Workload", name, ns);
  const w = g.get(wKey);
  if (!w) throw Object.assign(new Error(`No workload ${ns}/${name} in the graph`), { status: 404 });
  const pods = g.in(wKey, "PART_OF").map((e) => e.from);
  const services = new Set(), routes = new Set(), claims = new Set();
  let internet = false;
  for (const p of pods) {
    for (const e of g.in(p, "SELECTS")) services.add(e.from);
    for (const e of g.out(p, "CLAIMS")) claims.add(e.to);
  }
  for (const s of services) {
    for (const e of g.in(s, "TO")) routes.add(e.from);
    if (g.in(s, "REACHES").length) internet = true;
  }
  for (const r of routes) if (g.in(r, "REACHES").length) internet = true;
  const app = g.out(wKey, "PART_OF").map((e) => g.get(e.to))[0] || null;
  const appKey = app ? id("App", app.name, app.ns) : null;
  const business = appKey ? g.out(appKey, "SUPPORTS").map((e) => ({ name: g.get(e.to).name, tier: g.get(e.to).props.tier ?? null })) : [];
  const models = appKey ? g.out(appKey, "CALLS_MODEL").map((e) => g.get(e.to).name) : [];
  // Other workloads of the same app (they fail together with it, or call it).
  const siblings = appKey ? g.in(appKey, "PART_OF").map((e) => g.get(e.from)).filter((x) => x && x.id !== wKey).map((x) => x.name) : [];
  const nm = (k) => { const n = g.get(k); return n ? { kind: n.kind, name: n.name, ns: n.ns } : null; };
  const podView = (k) => { const n = g.get(k); const wl = g.out(k, "PART_OF")[0]; return n && { name: n.name, ready: !!n.props.ready, restarts: n.props.restarts ?? 0, waiting: n.props.waiting || null, phase: n.props.phase || null, node: n.props.node || null, workload: wl ? g.get(wl.to)?.name : null, mine: wl?.to === wKey }; };
  // Pods behind each service (all of them, not only this workload's).
  const behind = [...services].map((sk) => ({ service: g.get(sk).name, pods: g.out(sk, "SELECTS").map((e) => podView(e.to)).filter(Boolean) }));
  // Who calls it: workloads whose configuration names one of its services.
  const callers = [];
  for (const sk of services) for (const e of g.in(sk, "CALLS")) { const cw = g.get(e.from); if (cw && cw.id !== wKey) callers.push({ name: cw.name, ns: cw.ns, service: g.get(sk).name, how: e.props?.via || "config", key: e.props?.key || null, source: e.props?.source || null }); }
  // What it calls, and where those keep their data.
  const calls = g.out(wKey, "CALLS").map((e) => {
    const t = g.get(e.to);
    if (!t) return null;
    if (t.kind === "External") return { kind: "External", name: t.name, how: e.props?.via || "config", key: e.props?.key || null, source: e.props?.source || null };
    const tPods = g.out(e.to, "SELECTS").map((x) => x.to);
    const ready = tPods.filter((pk) => g.get(pk)?.props.ready).length;
    const stores = [...new Set(tPods.flatMap((pk) => g.out(pk, "CLAIMS").map((c) => g.get(c.to)?.name)).filter(Boolean))];
    const wl = tPods.length ? g.get(g.out(tPods[0], "PART_OF")[0]?.to)?.name : null;
    return { kind: "Service", name: t.name, ns: t.ns, workload: wl, pods: tPods.length, ready, stores, how: e.props?.via || "config", key: e.props?.key || null, source: e.props?.source || null };
  }).filter(Boolean);
  const myPods = pods.map(podView).filter(Boolean);
  return {
    capacity: { ready: myPods.filter((x) => x.ready).length, total: myPods.length },
    pods: myPods, behind, callers, calls,
    image: w.props.image || null, memLimit: w.props.memLimit || null,
    workload: { name, ns, kind: w.props.workloadKind || null, replicas: w.props.replicas ?? null, pods: pods.length },
    internet,
    routes: [...routes].map(nm).filter(Boolean),
    services: [...services].map(nm).filter(Boolean),
    app: app ? { name: app.name, owner: app.props.owner || null } : null,
    business, models, siblings: siblings.slice(0, 10),
    storage: [...claims].map(nm).filter(Boolean),
    impact: appImpact(g, { ns, name }),
  };
}

/**
 * The incident's application, as one picture: every workload of its namespace
 * with health and links, the likely root (the deepest unhealthy service on the
 * focus workload's dependency path that failed first), who is affected and how
 * many hops away, and what is untouched. Links carry how they were found.
 */
export function appImpact(g, { ns, name } = {}) {
  const wls = g.ofKind("Workload").filter((w) => w.ns === ns && !w.props.system);
  if (!wls.some((w) => w.name === name)) return null;
  const byKey = new Map(wls.map((w) => [w.id, w]));
  const health = (w) => {
    const pods = g.in(w.id, "PART_OF").map((e) => g.get(e.from)).filter(Boolean);
    const ready = pods.filter((p) => p.props.ready).length;
    const waiting = pods.map((p) => p.props.waiting).find(Boolean) || null;
    const since = pods.filter((p) => !p.props.ready).map((p) => p.props.notReadySince).filter(Boolean).sort()[0] || null;
    const restarts = pods.reduce((a, p) => a + (p.props.restarts || 0), 0);
    const state = !pods.length ? ((w.props.replicas ?? 0) > 0 ? "failing" : "idle") : ready === 0 ? "failing" : ready < pods.length ? "degraded" : "healthy";
    return { ready, total: pods.length, waiting, since, restarts, state };
  };
  const svcsOf = (wKey) => [...new Set(g.in(wKey, "PART_OF").flatMap((e) => g.in(e.from, "SELECTS").map((x) => x.from)))];
  const wlOfSvc = (sKey) => { const p = g.out(sKey, "SELECTS")[0]; const w = p && g.out(p.to, "PART_OF")[0]; return w ? w.to : null; };
  // Links between workloads of this app (caller → callee).
  const links = [];
  for (const w of wls) for (const e of g.out(w.id, "CALLS")) {
    const t = g.get(e.to);
    if (!t) continue;
    if (t.kind === "External") { links.push({ from: w.name, to: t.name, external: true, key: e.props?.key || null, value: e.props?.value || null, source: e.props?.source || null }); continue; }
    const tw = wlOfSvc(e.to);
    if (!tw || !byKey.has(tw) || tw === w.id) continue;
    links.push({ from: w.name, to: byKey.get(tw).name, service: t.name, key: e.props?.key || null, value: e.props?.value || null, source: e.props?.source || null });
  }
  const internetFacing = new Set(wls.filter((w) => svcsOf(w.id).some((sk) => g.in(sk, "REACHES").length || g.in(sk, "TO").some((r) => g.in(r.from, "REACHES").length))).map((w) => w.name));
  const nodes = new Map(wls.map((w) => [w.name, { name: w.name, kind: w.props.workloadKind || null, ...health(w), internet: internetFacing.has(w.name),
    calls: links.filter((l) => l.from === w.name && !l.external).map((l) => l.to), calledBy: links.filter((l) => l.to === w.name).map((l) => l.from) }]));
  const unhealthy = (n) => n && (n.state === "failing" || n.state === "degraded");
  // Downstream walk from the focus: the deepest unhealthy service, earliest failure first, is the likely root.
  const depth = new Map([[name, 0]]), q = [name];
  while (q.length) { const x = q.shift(); for (const y of nodes.get(x)?.calls || []) if (!depth.has(y)) { depth.set(y, depth.get(x) + 1); q.push(y); } }
  const cands = [...depth.keys()].map((n) => nodes.get(n)).filter(unhealthy);
  cands.sort((a, b) => (depth.get(b.name) - depth.get(a.name)) || String(a.since || "9").localeCompare(String(b.since || "9")));
  const root = cands[0]?.name || name;
  // Upstream walk from the root: who depends on it, and how many hops away.
  const hops = new Map([[root, 0]]), uq = [root];
  while (uq.length) { const x = uq.shift(); for (const y of nodes.get(x)?.calledBy || []) if (!hops.has(y)) { hops.set(y, hops.get(x) + 1); uq.push(y); } }
  const affected = [...hops.keys()].filter((n) => n !== root);
  const maxHop = Math.max(0, ...affected.map((n) => hops.get(n)));
  const levels = Array.from({ length: maxHop + 1 }, (_, h) => ({ hop: h, nodes: [...hops].filter(([, v]) => v === h).map(([k]) => k).sort() }));
  const customers = [...hops.keys()].some((n) => nodes.get(n)?.internet);
  // Links on the impact path, nearest first.
  const path = links.filter((l) => !l.external && hops.has(l.from) && hops.has(l.to) && hops.get(l.from) === hops.get(l.to) + 1)
    .sort((a, b) => hops.get(a.to) - hops.get(b.to) || a.from.localeCompare(b.from));
  const below = [...depth.keys()].filter((n) => depth.get(n) > (depth.get(root) || 0));
  return {
    app: ns, focus: name, root, rootIsFocus: root === name, focusDepth: depth.get(root) || 0,
    rootSince: nodes.get(root)?.since || null, focusSince: nodes.get(name)?.since || null,
    levels, customers, affected, path,
    healthyBelow: below.filter((n) => !unhealthy(nodes.get(n))),
    unaffected: [...nodes.keys()].filter((n) => !hops.has(n) && !depth.has(n)).sort(),
    services: [...nodes.values()].sort((a, b) => (unhealthy(b) - unhealthy(a)) || (hops.has(b.name) - hops.has(a.name)) || a.name.localeCompare(b.name)),
  };
}


/**
 * Where an image runs on this cluster (same repository, any tag): workloads,
 * their tag, memory limit and pod health. repo = "registry/path/name" without tag.
 */
export function imageUsage(g, { repo } = {}) {
  const want = String(repo || "").split("@")[0].replace(/:[^/]+$/, "");
  const out = [];
  for (const img of g.ofKind("Image")) {
    if (img.name.split("@")[0].replace(/:[^/]+$/, "") !== want) continue;
    const byWl = new Map();
    for (const e of g.in(img.id, "RUNS_IMAGE")) {
      const pod = g.get(e.from);
      const wk = g.out(e.from, "PART_OF")[0]?.to;
      const w = wk ? g.get(wk) : null;
      if (!w) continue;
      const cur = byWl.get(w.id) || { workload: w.name, ns: w.ns, image: img.name, tag: (img.name.split("@")[0].match(/:([^/]+)$/) || [])[1] || "latest", memLimit: w.props.memLimit || null, pods: 0, ready: 0, restarts: 0 };
      cur.pods++; if (pod.props.ready) cur.ready++; cur.restarts += pod.props.restarts || 0;
      byWl.set(w.id, cur);
    }
    out.push(...byWl.values());
  }
  return out;
}
