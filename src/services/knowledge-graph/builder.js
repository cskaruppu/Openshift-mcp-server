/**
 * Builds one cluster's knowledge graph from what the cluster API returns.
 * Pure: takes plain lists, returns a Graph. No Secret contents are read:
 * secret NAMES come from the pods that mount them.
 *
 * Labels (on a workload, or on its namespace) that add business meaning:
 *   tcs.com/business-service   "Checkout journey"
 *   tcs.com/tier               "1" | "2" | "3"
 *   tcs.com/data-class         "pci" | "pii" | "customer" | "confidential"
 *   tcs.com/owner              team or person
 *   tcs.com/uses-model         "llama-31-8b,bge-m3" (InferenceService names an app calls)
 */
import { Graph, id } from "./graph.js";

export const LABELS = {
  business: "tcs.com/business-service",
  tier: "tcs.com/tier",
  dataClass: "tcs.com/data-class",
  owner: "tcs.com/owner",
  usesModel: "tcs.com/uses-model",
};
const SYSTEM_NS = /^(openshift|kube-|default$|kube$|openshift$)/;

const meta = (o) => o?.metadata || {};
const labelsOf = (o) => meta(o).labels || {};
const annOf = (o) => meta(o).annotations || {};

function selectorMatches(sel, labels) {
  if (!sel || !Object.keys(sel).length) return false;
  return Object.entries(sel).every(([k, v]) => labels?.[k] === v);
}
function labelSelectorMatches(ls, labels) {
  if (!ls) return true;
  const ml = ls.matchLabels || {};
  if (!Object.entries(ml).every(([k, v]) => labels?.[k] === v)) return false;
  for (const e of ls.matchExpressions || []) {
    const has = Object.prototype.hasOwnProperty.call(labels || {}, e.key);
    const val = labels?.[e.key];
    if (e.operator === "In" && !(has && (e.values || []).includes(val))) return false;
    if (e.operator === "NotIn" && has && (e.values || []).includes(val)) return false;
    if (e.operator === "Exists" && !has) return false;
    if (e.operator === "DoesNotExist" && has) return false;
  }
  return true;
}

export function normImage(img = "") {
  return String(img).split("@")[0].replace(/^docker\.io\//, "");
}
function imageRepo(img = "") {
  return normImage(img).split(":")[0].split("/").pop().toLowerCase();
}

const tierOf = (v) => { const n = parseInt(String(v || "").replace(/\D/g, ""), 10); return Number.isFinite(n) ? n : null; };

/**
 * raw: { nodes, namespaces, pods, replicasets, deployments, statefulsets, daemonsets,
 *        services, routes, ingresses, pvcs, pvs, serviceaccounts, roles, clusterroles,
 *        rolebindings, clusterrolebindings, groups, networkpolicies, isvcs, scans }
 */
export function buildGraph(raw = {}, { cluster = "local", at = new Date().toISOString() } = {}) {
  const g = new Graph({ cluster, at });
  const L = (k) => (Array.isArray(raw[k]) ? raw[k] : []).filter((x) => x && typeof x === "object");

  const nsLabels = new Map(L("namespaces").map((n) => [meta(n).name, labelsOf(n)]));
  const internet = g.add("Internet", "internet", { label: "Internet" });

  for (const n of L("namespaces")) {
    const l = labelsOf(n);
    g.add("Namespace", meta(n).name, { dataClass: l[LABELS.dataClass] || null, business: l[LABELS.business] || null, tier: tierOf(l[LABELS.tier]), owner: l[LABELS.owner] || null, system: SYSTEM_NS.test(meta(n).name) });
  }

  for (const n of L("nodes")) {
    const cap = n.status?.capacity || {};
    const l = labelsOf(n);
    const ready = (n.status?.conditions || []).find((c) => c.type === "Ready")?.status === "True";
    g.add("Node", meta(n).name, {
      ready, gpus: parseInt(cap["nvidia.com/gpu"] || "0", 10) || 0, gpuProduct: l["nvidia.com/gpu.product"] || null,
      zone: l["topology.kubernetes.io/zone"] || null, roles: Object.keys(l).filter((k) => k.startsWith("node-role.kubernetes.io/")).map((k) => k.split("/")[1]),
      schedulable: !n.spec?.unschedulable,
    });
  }

  // Workloads: ReplicaSet → Deployment, so pods point at the thing people name.
  const rsOwner = new Map();
  for (const rs of L("replicasets")) {
    const o = (meta(rs).ownerReferences || [])[0];
    if (o) rsOwner.set(`${meta(rs).namespace}/${meta(rs).name}`, { kind: o.kind, name: o.name });
  }
  const wlLabels = new Map();
  for (const [kind, list] of [["Deployment", L("deployments")], ["StatefulSet", L("statefulsets")], ["DaemonSet", L("daemonsets")]]) {
    for (const w of list) wlLabels.set(`${kind}:${meta(w).namespace}/${meta(w).name}`, { labels: { ...(w.spec?.template?.metadata?.labels || {}), ...labelsOf(w) }, replicas: w.spec?.replicas ?? null });
  }

  const workloadOf = (p) => {
    const o = (meta(p).ownerReferences || [])[0];
    if (!o) return { kind: "Pod", name: meta(p).name };
    if (o.kind === "ReplicaSet") {
      const up = rsOwner.get(`${meta(p).namespace}/${o.name}`);
      if (up) return up;
      return { kind: "Deployment", name: o.name.replace(/-[a-z0-9]{5,10}$/, "") };
    }
    return { kind: o.kind, name: o.name };
  };

  const appFor = (ns, labels) => labels["app.kubernetes.io/part-of"] || labels["app.kubernetes.io/name"] || labels.app || ns;

  // Services and what they select, built after pods.
  const pods = [];
  for (const p of L("pods")) {
    const m = meta(p), ns = m.namespace;
    if (!ns) continue;
    const phase = p.status?.phase;
    if (phase === "Succeeded" || phase === "Failed") continue;
    const wl = workloadOf(p);
    const wlKey = `${wl.kind}:${ns}/${wl.name}`;
    const wlInfo = wlLabels.get(wlKey);
    const labels = { ...(wlInfo?.labels || {}), ...labelsOf(p) };
    const nsl = nsLabels.get(ns) || {};
    const secrets = new Set();
    for (const v of p.spec?.volumes || []) {
      if (v.secret?.secretName) secrets.add(v.secret.secretName);
      for (const s of v.projected?.sources || []) if (s.secret?.name) secrets.add(s.secret.name);
    }
    for (const c of [...(p.spec?.containers || []), ...(p.spec?.initContainers || [])]) {
      for (const e of c.env || []) if (e.valueFrom?.secretKeyRef?.name) secrets.add(e.valueFrom.secretKeyRef.name);
      for (const e of c.envFrom || []) if (e.secretRef?.name) secrets.add(e.secretRef.name);
    }
    const privileged = (p.spec?.containers || []).some((c) => c.securityContext?.privileged) || !!p.spec?.hostNetwork || !!p.spec?.hostPID;
    const cs = p.status?.containerStatuses || [];
    const podKey = g.add("Pod", m.name, { ns, phase, labels, privileged, sa: p.spec?.serviceAccountName || "default",
      ready: cs.length > 0 && cs.every((c) => c.ready), restarts: cs.reduce((a, c) => a + (c.restartCount || 0), 0),
      waiting: cs.find((c) => c.state?.waiting?.reason)?.state.waiting.reason || null, node: p.spec?.nodeName || null,
      // When the pod stopped being ready: orders failures along a dependency chain (which failed first).
      notReadySince: (p.status?.conditions || []).find((c) => c.type === "Ready" && c.status === "False")?.lastTransitionTime || null });
    pods.push({ p, key: podKey, labels, ns, wl: null });

    if (p.spec?.nodeName) { g.add("Node", p.spec.nodeName, {}); g.link(podKey, "RUNS_ON", id("Node", p.spec.nodeName)); }
    g.link(podKey, "IN", id("Namespace", ns));

    const c0 = (p.spec?.containers || [])[0] || {};
    const wKey = g.add("Workload", wl.name, { ns, workloadKind: wl.kind, replicas: wlInfo?.replicas ?? null, system: SYSTEM_NS.test(ns),
      memLimit: c0.resources?.limits?.memory || null, memRequest: c0.resources?.requests?.memory || null, image: c0.image ? normImage(c0.image) : null });
    g.link(podKey, "PART_OF", wKey);
    pods[pods.length - 1].wl = wKey;
    const appName = appFor(ns, labels);
    const business = labels[LABELS.business] || nsl[LABELS.business] || null;
    const tier = tierOf(labels[LABELS.tier] ?? nsl[LABELS.tier]);
    const appKey = g.add("App", appName, { ns, owner: labels[LABELS.owner] || nsl[LABELS.owner] || null, system: SYSTEM_NS.test(ns) });
    g.link(wKey, "PART_OF", appKey);
    if (business) {
      const bKey = g.add("BusinessService", business, { tier });
      g.link(appKey, "SUPPORTS", bKey);
    }
    for (const mName of String(labels[LABELS.usesModel] || "").split(",").map((s) => s.trim()).filter(Boolean)) {
      const isvc = g.add("InferenceService", mName, { ns: "*" });
      g.link(appKey, "CALLS_MODEL", isvc);
    }

    const sa = p.spec?.serviceAccountName || "default";
    const saKey = g.add("ServiceAccount", sa, { ns });
    g.link(podKey, "RUNS_AS", saKey);
    for (const s of secrets) {
      const sKey = g.add("Secret", s, { ns, dataClass: nsl[LABELS.dataClass] || null });
      g.link(podKey, "MOUNTS", sKey);
    }
    for (const v of p.spec?.volumes || []) {
      if (v.persistentVolumeClaim?.claimName) {
        const c = g.add("PVC", v.persistentVolumeClaim.claimName, { ns });
        g.link(podKey, "CLAIMS", c);
      }
    }
    for (const c of p.spec?.containers || []) {
      if (!c.image) continue;
      const iKey = g.add("Image", normImage(c.image), { repo: imageRepo(c.image) });
      g.link(podKey, "RUNS_IMAGE", iKey);
    }
    const isvcName = labels["serving.kserve.io/inferenceservice"];
    if (isvcName) {
      const isvc = g.add("InferenceService", isvcName, { ns: "*" });
      g.link(podKey, "SERVES_FOR", isvc);
    }
  }

  for (const s of L("services")) {
    const m = meta(s), ns = m.namespace;
    const sKey = g.add("Service", m.name, { ns, type: s.spec?.type || "ClusterIP" });
    for (const pp of pods) if (pp.ns === ns && selectorMatches(s.spec?.selector, pp.labels)) g.link(sKey, "SELECTS", pp.key);
    if (["LoadBalancer", "NodePort"].includes(s.spec?.type)) g.link(internet, "REACHES", sKey, { via: s.spec.type });
  }
  for (const r of L("routes")) {
    const m = meta(r), ns = m.namespace;
    const rKey = g.add("Route", m.name, { ns, host: r.spec?.host || null, tls: r.spec?.tls?.termination || null });
    for (const b of [r.spec?.to, ...(r.spec?.alternateBackends || [])].filter(Boolean)) g.link(rKey, "TO", id("Service", b.name, ns));
    g.link(internet, "REACHES", rKey);
  }
  for (const ing of L("ingresses")) {
    const m = meta(ing), ns = m.namespace;
    const iKey = g.add("Route", m.name, { ns, host: ing.spec?.rules?.[0]?.host || null, ingress: true });
    for (const rule of ing.spec?.rules || []) for (const p of rule.http?.paths || []) if (p.backend?.service?.name) g.link(iKey, "TO", id("Service", p.backend.service.name, ns));
    g.link(internet, "REACHES", iKey);
  }

  // Who calls whom, from configuration: env values and ConfigMap entries that
  // name a service (host, host:port, URL, name.ns[.svc]). One link per workload.
  callsFromConfig(g, pods, L("configmaps"));

  const pvByName = new Map(L("pvs").map((pv) => [meta(pv).name, pv]));
  for (const c of L("pvcs")) {
    const m = meta(c);
    const cKey = g.add("PVC", m.name, { ns: m.namespace, accessModes: c.spec?.accessModes || [], storageClass: c.spec?.storageClassName || null });
    const pv = pvByName.get(c.spec?.volumeName);
    if (!pv) continue;
    const pinned = (pv.spec?.nodeAffinity?.required?.nodeSelectorTerms || []).flatMap((t) => t.matchExpressions || []).find((e) => /hostname/.test(e.key))?.values?.[0] || null;
    const vKey = g.add("PV", meta(pv).name, { local: !!pv.spec?.local || !!pv.spec?.hostPath, pinnedNode: pinned, storageClass: pv.spec?.storageClassName || null });
    g.link(cKey, "BOUND_TO", vKey);
    if (pinned) { g.add("Node", pinned, {}); g.link(vKey, "PINNED_TO", id("Node", pinned)); }
  }

  // Network policies: which pods are isolated for ingress / egress.
  for (const np of L("networkpolicies")) {
    const m = meta(np), ns = m.namespace;
    const types = np.spec?.policyTypes || (np.spec?.egress ? ["Ingress", "Egress"] : ["Ingress"]);
    const egressNone = types.includes("Egress") && !(np.spec?.egress || []).length;
    const ingressNone = types.includes("Ingress") && !(np.spec?.ingress || []).length;
    for (const pp of pods) {
      if (pp.ns !== ns || !labelSelectorMatches(np.spec?.podSelector, pp.labels)) continue;
      const node = g.get(pp.key);
      node.props.ingressIsolated = node.props.ingressIsolated || types.includes("Ingress");
      node.props.egressIsolated = node.props.egressIsolated || types.includes("Egress");
      if (egressNone) node.props.egressDenied = true;
      if (ingressNone) node.props.ingressDenied = true;
    }
  }

  // RBAC: subject → binding → role. Rules are kept on the role.
  // Aggregated ClusterRoles (admin, edit, view…) can come back with "rules": null.
  const compactRules = (rules) => (Array.isArray(rules) ? rules : []).filter(Boolean).map((r) => ({ v: r.verbs || [], r: r.resources || [], g: r.apiGroups || [""], n: r.resourceNames || [] }));
  for (const cr of L("clusterroles")) g.add("Role", meta(cr).name, { cluster: true, rules: compactRules(cr.rules) });
  for (const r of L("roles")) g.add("Role", meta(r).name, { ns: meta(r).namespace, cluster: false, rules: compactRules(r.rules) });
  const subjectKey = (s, bindingNs) => {
    if (s.kind === "User") return g.add("User", s.name, {});
    if (s.kind === "Group") return g.add("Group", s.name, {});
    if (s.kind === "ServiceAccount") return g.add("ServiceAccount", s.name, { ns: s.namespace || bindingNs });
    return null;
  };
  for (const [kind, list] of [["ClusterRoleBinding", L("clusterrolebindings")], ["RoleBinding", L("rolebindings")]]) {
    for (const b of list) {
      const m = meta(b);
      const scope = kind === "ClusterRoleBinding" ? "*" : m.namespace;
      const bKey = g.add("Binding", m.name, { ns: kind === "RoleBinding" ? m.namespace : "", bindingKind: kind, scope, created: m.creationTimestamp || null });
      const ref = b.roleRef || {};
      const rKey = ref.kind === "ClusterRole" ? id("Role", ref.name) : id("Role", ref.name, m.namespace);
      if (!g.get(rKey)) g.add("Role", ref.name, ref.kind === "ClusterRole" ? { cluster: true, rules: [] } : { ns: m.namespace, cluster: false, rules: [] });
      g.link(bKey, "GRANTS", rKey);
      for (const s of b.subjects || []) { const sk = subjectKey(s, m.namespace); if (sk) g.link(sk, "BOUND_TO", bKey); }
    }
  }
  for (const grp of L("groups")) {
    const gKey = g.add("Group", meta(grp).name, {});
    for (const u of grp.users || []) g.link(gKey, "HAS_MEMBER", g.add("User", u, {}));
  }

  // Models served (KServe).
  for (const s of L("isvcs")) {
    const m = meta(s), a = annOf(s), l = labelsOf(s);
    const pred = s.spec?.predictor || {};
    const model = pred.model || {};
    const modelName = a["tcs.com/model"] || l["tcs.com/model"] || String(model.storageUri || pred.storageUri || m.name).split("/").filter(Boolean).pop() || m.name;
    const isvc = g.add("InferenceService", m.name, {
      ns: "*", namespace: m.namespace, runtime: model.runtime || null, format: model.modelFormat?.name || null,
      minReplicas: pred.minReplicas ?? null, ready: (s.status?.conditions || []).find((c) => c.type === "Ready")?.status === "True",
      url: s.status?.url || null, owner: a["tcs.com/owner"] || l[LABELS.owner] || null,
      modelCard: a["tcs.com/model-card"] || null, licence: a["tcs.com/licence"] || a["tcs.com/license"] || null,
      riskClass: a["tcs.com/risk-class"] || null, oversight: a["tcs.com/human-oversight"] || null,
      trainingData: a["tcs.com/training-data"] || null,
    });
    const mKey = g.add("Model", modelName, { version: a["tcs.com/model-version"] || null, storageUri: model.storageUri || pred.storageUri || null });
    g.link(isvc, "SERVES", mKey);
    for (const d of String(a["tcs.com/data-sources"] || "").split(",").map((x) => x.trim()).filter(Boolean)) {
      const [name, owner] = d.split("@");
      const dKey = g.add("DataSource", name, { owner: owner || null });
      g.link(mKey, "USES_DATA", dKey);
    }
  }

  // Vulnerabilities from the image scanner (names only; the scanner owns the detail).
  const imageByRepo = new Map();
  for (const n of g.ofKind("Image")) { const r = n.props.repo; if (!imageByRepo.has(r)) imageByRepo.set(r, []); imageByRepo.get(r).push(n.id); }
  for (const res of L("scans")) {
    const targets = g.get(id("Image", normImage(res.image))) ? [id("Image", normImage(res.image))] : (imageByRepo.get(imageRepo(res.image)) || []);
    for (const v of Array.isArray(res.vulnerabilities) ? res.vulnerabilities : []) {
      if (!v?.id) continue;
      const sev = String(v.severity || "").toLowerCase();
      if (!["critical", "high"].includes(sev)) continue;
      const cKey = g.add("CVE", v.id, { severity: sev, cvss: v.cvss ?? null, kev: !!v.kev, epss: v.epss ?? null });
      for (const t of targets) g.link(t, "HAS_CVE", cKey, { pkg: v.package || v.pkgName || null, fixed: v.fixedVersion || (v.fixedVersions || [])[0] || null });
    }
  }

  return g;
}


/* ───────────── call links from configuration ───────────── */

const HOST_RE = /(?:[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]+@)?)?([a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)*)(?::(\d{2,5}))?/gi;

/** Service names a configuration value points at. svcIndex: Map("ns/name" → key). */
export function serviceRefs(value, ns, svcIndex) {
  const v = String(value || "").trim();
  if (!v || v.length > 2000) return [];
  const out = new Set();
  const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(v);
  for (const m of v.matchAll(HOST_RE)) {
    const host = m[1].toLowerCase(), port = m[2];
    const parts = host.split(".");
    let key = null;
    if (parts.length >= 2 && (parts[2] === "svc" || parts.length === 2)) key = svcIndex.get(`${parts[1]}/${parts[0]}`); // name.ns[.svc…]
    // A bare name counts only when it is clearly a host: the whole value, host:port, or a URL host.
    if (!key && parts.length === 1 && (v.toLowerCase() === host || port || isUrl)) key = svcIndex.get(`${ns}/${host}`);
    if (key) out.add(key);
  }
  return [...out];
}

/** External hosts a value calls (URLs outside the cluster). */
export function externalHosts(value) {
  const v = String(value || "");
  const out = new Set();
  for (const m of v.matchAll(/\b(?:https?|grpcs?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqps?|kafka|s3):\/\/(?:[^@/\s]+@)?([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?/gi)) {
    const h = m[1].toLowerCase();
    if (!/\.svc(\.|$)|\.cluster\.local$|^localhost$/.test(h)) out.add(h);
  }
  return [...out];
}

function callsFromConfig(g, pods, configmaps) {
  const svcIndex = new Map(g.ofKind("Service").map((n) => [`${n.ns}/${n.name}`, n.id]));
  const cmData = new Map(configmaps.map((c) => [`${c.metadata?.namespace}/${c.metadata?.name}`, c.data || {}]));
  const done = new Set();
  for (const pp of pods) {
    if (!pp.wl || done.has(pp.wl) || /^(openshift|kube-)/.test(pp.ns)) continue;
    done.add(pp.wl);
    const own = new Set(g.in(pp.key, "SELECTS").map((e) => e.from));
    const seen = new Map(), ext = new Map();
    // The value as configured (host:port or URL), without any user:password part, for "how we know".
    const shown = (val) => String(val ?? "").replace(/\/\/[^/@\s]*@/, "//").slice(0, 80);
    const note = (val, key, source) => {
      for (const s of serviceRefs(val, pp.ns, svcIndex)) if (!own.has(s) && !seen.has(s)) seen.set(s, { key, source, value: source === "env" ? shown(val) : null });
      for (const h of externalHosts(val)) if (!ext.has(h)) ext.set(h, { key, source });
    };
    for (const c of [...(pp.p.spec?.containers || []), ...(pp.p.spec?.initContainers || [])]) {
      for (const e of c.env || []) {
        if (e.value != null) note(e.value, e.name, "env");
        const r = e.valueFrom?.configMapKeyRef;
        if (r) note(cmData.get(`${pp.ns}/${r.name}`)?.[r.key], e.name, `ConfigMap ${r.name}`);
      }
      for (const ef of c.envFrom || []) {
        const d = ef.configMapRef?.name ? cmData.get(`${pp.ns}/${ef.configMapRef.name}`) : null;
        for (const [k, v] of Object.entries(d || {})) note(v, k, `ConfigMap ${ef.configMapRef.name}`);
      }
    }
    for (const v of pp.p.spec?.volumes || []) {
      const d = v.configMap?.name ? cmData.get(`${pp.ns}/${v.configMap.name}`) : null;
      for (const [k, val] of Object.entries(d || {})) if (String(val).length < 4000) note(val, k, `ConfigMap ${v.configMap.name} (file)`);
    }
    for (const [s, w] of seen) g.link(pp.wl, "CALLS", s, { via: "config", key: w.key, source: w.source, value: w.value || null });
    for (const [h, w] of [...ext].slice(0, 8)) { const x = g.add("External", h, {}); g.link(pp.wl, "CALLS", x, { via: "config", key: w.key, source: w.source }); }
  }
}
