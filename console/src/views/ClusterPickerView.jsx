import { useState, useRef, useEffect, useCallback, useMemo, Component } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet } from "../api/client";
import { useAuthStore } from "../store/authStore";
import { useThemeStore } from "../store/themeStore";
import { showToast } from "../store/toastStore";
import { PLATFORM_MAP, getPlatformInfo } from "../lib/platforms";
import { useCommandCenterEnabled } from "../components/commandcenter/CommandCenter";
import { HardwareRow } from "../components/ClusterCompute";
import { renderMarkdown } from "../utils/markdown";

class ModalErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(err, info) { console.error("[ConnectClusterModal]", err, info?.componentStack); }
  render() {
    if (!this.state.error) return this.props.children;
    return createPortal(
      <div className="ccm-overlay" onClick={this.props.onClose}>
        <div className="ccm" onClick={(e) => e.stopPropagation()} style={{ padding: 32, textAlign: "center" }}>
          <h3 style={{ color: "#ef4444", marginBottom: 12 }}>Modal Error</h3>
          <p style={{ color: "#94a3b8", fontSize: 13, marginBottom: 12 }}>Something went wrong while rendering the cluster connection form.</p>
          <pre style={{ background: "#1e293b", color: "#f8fafc", padding: 12, borderRadius: 8, fontSize: 11, textAlign: "left", overflow: "auto", maxHeight: 120 }}>
            {this.state.error?.message || "Unknown error"}
          </pre>
          <div style={{ marginTop: 16, display: "flex", gap: 10, justifyContent: "center" }}>
            <button onClick={() => this.setState({ error: null })} style={{ padding: "8px 20px", background: "#6366f1", color: "#fff", border: "none", borderRadius: 8, cursor: "pointer", fontWeight: 600 }}>
              Try Again
            </button>
            <button onClick={this.props.onClose} style={{ padding: "8px 20px", background: "transparent", color: "#94a3b8", border: "1px solid #334155", borderRadius: 8, cursor: "pointer", fontWeight: 600 }}>
              Close
            </button>
          </div>
        </div>
      </div>,
      document.body
    );
  }
}

const PLATFORMS = {
  openshift: { ...PLATFORM_MAP.openshift, ns: "openshift-mcp",      cli: "oc" },
  rancher:   { ...PLATFORM_MAP.rancher,   ns: "tcs-agentic-system", cli: "kubectl" },
  eks:       { ...PLATFORM_MAP.eks,        ns: "tcs-agentic-system", cli: "kubectl" },
  aks:       { ...PLATFORM_MAP.aks,        ns: "tcs-agentic-system", cli: "kubectl" },
  gke:       { ...PLATFORM_MAP.gke,        ns: "tcs-agentic-system", cli: "kubectl" },
  k8s:       { ...PLATFORM_MAP.k8s,        ns: "tcs-agentic-system", cli: "kubectl" },
};

const AGENT_IMAGE = "quay.io/karuppucs/openshift-mcp-server:latest";

function statusDisplay(status) {
  if (status === "live" || status === "active" || status === "connected") return { label: "Active", color: "var(--ok)", pulse: true };
  if (status === "waiting" || status === "registered") return { label: "Awaiting Data", color: "var(--accent2)", pulse: true };
  if (status === "stale") return { label: "Stale", color: "var(--warn)", pulse: false };
  if (status === "unreachable" || status === "error") return { label: "Unreachable", color: "var(--crit)", pulse: false };
  if (status === "auth-error") return { label: "Auth Error", color: "var(--crit)", pulse: false };
  if (status === "pending") return { label: "Agent Not Installed", color: "var(--warn)", pulse: false };
  return { label: status || "Connecting", color: "var(--text2)", pulse: false };
}

function computeHealthScore(data) {
  if (!data || typeof data !== "object") return { score: 0, label: "--", color: "#64748b" };
  let total = 0, weight = 0;
  const nodes = data.nodes || {};
  if (nodes.total > 0) {
    total += ((nodes.ready || 0) / nodes.total) * 100 * 40;
    weight += 40;
  }
  const ops = data.operators || {};
  if (ops.total > 0) {
    total += ((ops.healthy || 0) / ops.total) * 100 * 40;
    weight += 40;
  }
  const pods = data.pods || {};
  if (pods.total > 0) {
    const running = pods.running ?? 0;
    total += (running / pods.total) * 100 * 20;
    weight += 20;
  }
  const score = weight > 0 ? Math.round(total / weight) : 0;
  const color = score >= 90 ? "#22c55e" : score >= 70 ? "#f59e0b" : "#ef4444";
  const label = score >= 90 ? "Healthy" : score >= 70 ? "Warning" : "Degraded";
  const bd = { nodes, ops, pods };
  const titleParts = [];
  if (nodes.total > 0) titleParts.push(`Nodes: ${nodes.ready || 0}/${nodes.total} (${Math.round(((nodes.ready||0)/nodes.total)*100)}%) — weight 40%`);
  if (ops.total > 0) titleParts.push(`Operators: ${ops.healthy || 0}/${ops.total} (${Math.round(((ops.healthy||0)/ops.total)*100)}%) — weight 40%`);
  if (pods.total > 0) titleParts.push(`Pods: ${pods.running ?? 0}/${pods.total} (${Math.round(((pods.running??0)/pods.total)*100)}%) — weight 20%`);
  const title = titleParts.length > 0 ? `Health Breakdown:\n${titleParts.join("\n")}` : "";
  return { score, label, color, breakdown: bd, title };
}

function parseNodeStr(str) {
  if (!str || str === "--") return { ready: 0, total: 0 };
  const m = String(str).match(/(\d+)\s*\/\s*(\d+)/);
  return m ? { ready: parseInt(m[1]), total: parseInt(m[2]) } : { ready: 0, total: 0 };
}

function HealthRing({ score, icon, color }) {
  const pct = Math.min(100, Math.max(0, score || 0));
  const r = 23;
  const circ = 2 * Math.PI * r;
  const offset = circ - (pct / 100) * circ;
  const ringColor = pct >= 90 ? "#22c55e" : pct >= 70 ? "#f59e0b" : pct > 0 ? "#ef4444" : "#64748b";
  return (
    <div className="cp-card-health-ring">
      <svg viewBox="0 0 52 52" width="52" height="52">
        <circle cx="26" cy="26" r={r} className="cp-health-track" />
        <circle cx="26" cy="26" r={r} className="cp-health-bar" stroke={ringColor}
          strokeDasharray={circ} strokeDashoffset={offset} />
      </svg>
      <div className="cp-card-icon" style={{ background: color + "15", color }}>
        {icon}
      </div>
    </div>
  );
}

function HealthTooltip({ breakdown }) {
  if (!breakdown) return null;
  const { nodes, ops, pods } = breakdown;
  const pct = (a, b) => b > 0 ? Math.round((a / b) * 100) : null;
  const rows = [];
  if (nodes.total > 0) rows.push({ label: "Nodes", val: `${nodes.ready || 0}/${nodes.total}`, pct: pct(nodes.ready || 0, nodes.total), w: "40%" });
  if (ops.total > 0) rows.push({ label: "Operators", val: `${ops.healthy || 0}/${ops.total}`, pct: pct(ops.healthy || 0, ops.total), w: "40%" });
  if (pods.total > 0) rows.push({ label: "Pods", val: `${pods.running ?? 0}/${pods.total}`, pct: pct(pods.running ?? 0, pods.total), w: "20%" });
  if (rows.length === 0) return null;
  return (
    <div className="cp-health-tooltip">
      {rows.map(r => (
        <div key={r.label} className="cp-ht-row">
          <span className="cp-ht-label">{r.label}</span>
          <span className="cp-ht-val">{r.val}</span>
          <span className="cp-ht-pct" style={{ color: r.pct >= 95 ? "#22c55e" : r.pct >= 80 ? "#f59e0b" : "#ef4444" }}>{r.pct}%</span>
          <span className="cp-ht-weight">{r.w}</span>
        </div>
      ))}
    </div>
  );
}

function AlertBadges({ critical, warning }) {
  if (!critical && !warning) return null;
  return (
    <div className="cp-card-alerts">
      {critical > 0 && <span className="cp-alert-badge crit">{critical} crit</span>}
      {warning > 0 && <span className="cp-alert-badge warn">{warning} warn</span>}
    </div>
  );
}

function UtilBar({ percent, color }) {
  const p = Math.min(100, Math.max(0, percent || 0));
  const barColor = p > 85 ? "#ef4444" : p > 65 ? "#f59e0b" : (color || "#22c55e");
  return (
    <div className="cp-util-bar">
      <div className="cp-util-fill" style={{ width: `${p}%`, background: barColor }} />
    </div>
  );
}

function ConnBadge({ type }) {
  const labels = { direct: "Direct", agent: "Agent", spoke: "Spoke" };
  return <span className={`cp-conn-badge ${type || "spoke"}`}>{labels[type] || "Spoke"}</span>;
}

function KebabMenu({ items }) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef(null);
  const dropRef = useRef(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });

  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (btnRef.current?.contains(e.target)) return;
      if (dropRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  useEffect(() => {
    if (!open || !btnRef.current) return;
    const recalc = () => {
      const rect = btnRef.current.getBoundingClientRect();
      const dropH = Math.min(items.length * 42, 320);
      const spaceBelow = window.innerHeight - rect.bottom - 8;
      const top = spaceBelow >= dropH ? rect.bottom + 4 : rect.top - dropH - 4;
      const left = Math.max(8, rect.right - 200);
      setPos({ top, left });
    };
    recalc();
    window.addEventListener("scroll", recalc, true);
    window.addEventListener("resize", recalc);
    return () => { window.removeEventListener("scroll", recalc, true); window.removeEventListener("resize", recalc); };
  }, [open, items.length]);

  const dropdown = open ? createPortal(
    <div ref={dropRef} className="kebab-dropdown open" style={{ position: "fixed", top: pos.top, left: pos.left, zIndex: 99999 }}>
      {items.map((item, i) =>
        item.sep ? <div key={i} className="kebab-sep" /> : (
          <button key={i} className={"kebab-item" + (item.danger ? " danger" : "")} onClick={() => { setOpen(false); item.action(); }}>
            <span>{item.icon}</span> {item.label}
          </button>
        )
      )}
    </div>,
    document.body
  ) : null;

  return (
    <div className="kebab-menu" onClick={(e) => e.stopPropagation()}>
      <button ref={btnRef} className="kebab-btn" onClick={() => setOpen(!open)} title="Cluster actions">&#x22EE;</button>
      {dropdown}
    </div>
  );
}

async function clusterAction(url, method, successMsg, onDone) {
  try {
    const res = await fetch(url, { method: method || "POST" });
    const data = await res.json().catch(() => ({}));
    if (res.ok && onDone) onDone(data);
    return { ok: res.ok, data };
  } catch (err) {
    showToast("Error: " + err.message, "err");
    return { ok: false, error: err.message };
  }
}

function parseKubeconfig(text) {
  if (!text) return null;
  const t = text.trim();
  if (!t.includes("apiVersion") || (!t.includes("clusters:") && !t.includes("kind: Config"))) return null;
  let server = null, token = null;
  for (const line of t.split("\n")) {
    const s = line.trim();
    if (!server && /^server:\s*.+/.test(s)) {
      server = s.replace(/^server:\s*/, "").replace(/^["']|["']$/g, "").trim();
    }
    if (!token && /^token:\s*.+/.test(s)) {
      token = s.replace(/^token:\s*/, "").replace(/^["']|["']$/g, "").trim();
    }
  }
  return (server || token) ? { server, token } : null;
}

function generateAgentYAML(platform, clusterName, apiUrl, allowActions, hubToken) {
  const p = PLATFORMS[platform] || PLATFORMS.k8s;
  const ns = p.ns;
  const safeName = (clusterName || "my-cluster").replace(/[^a-z0-9-]/gi, "-").toLowerCase();
  const serverUrl = location.origin;
  const date = new Date().toISOString().split("T")[0];
  const N = "agentic-ai-agent";

  const L = [];
  L.push("# ============================================================");
  L.push("# TCS Agentic AI — Cluster Agent Deployment");
  L.push(`# Platform : ${p.name}`);
  L.push(`# Cluster  : ${clusterName || safeName}`);
  L.push(`# Registry : ${AGENT_IMAGE}`);
  L.push(`# Generated: ${date}`);
  L.push("# ============================================================");
  L.push("#");
  L.push(`# Apply with: ${p.cli} apply -f ${N}-${platform}.yaml`);
  L.push(`# Remove with: ${p.cli} delete -f ${N}-${platform}.yaml`);
  L.push("#");
  L.push("# Prerequisites:");
  L.push("#   - Cluster admin or equivalent RBAC permissions");
  L.push(`#   - Network access from cluster to hub: ${serverUrl}`);
  if (platform === "openshift") L.push("#   - OpenShift 4.x with cluster-admin or dedicated role");
  else if (platform === "eks") { L.push("#   - EKS cluster with aws-auth ConfigMap configured"); L.push("#   - ECR pull access or public quay.io access"); }
  else if (platform === "aks") L.push("#   - AKS cluster with Azure RBAC or Kubernetes RBAC");
  else if (platform === "gke") L.push("#   - GKE cluster with Workload Identity or node SA");
  else if (platform === "rancher") L.push("#   - Rancher-managed cluster with project access");
  L.push("# ============================================================");
  L.push("");

  // Namespace
  L.push("---", "apiVersion: v1", "kind: Namespace", "metadata:", `  name: ${ns}`, "  labels:", `    app.kubernetes.io/name: ${N}`, "    app.kubernetes.io/part-of: tcs-agentic-ai", "    app.kubernetes.io/managed-by: openshift-mcp-hub");
  if (platform === "openshift") L.push("  annotations:", '    openshift.io/description: "TCS AI-Native Cluster Agent"');
  L.push("");

  // ServiceAccount
  L.push("---", "apiVersion: v1", "kind: ServiceAccount", "metadata:", `  name: ${N}`, `  namespace: ${ns}`, "  labels:", `    app.kubernetes.io/name: ${N}`);
  if (platform === "eks") L.push("  # Uncomment for IRSA:", "  # annotations:", `  #   eks.amazonaws.com/role-arn: arn:aws:iam::ACCOUNT:role/${N}`);
  else if (platform === "aks") L.push("  # Uncomment for Azure Workload Identity:", "  # annotations:", "  #   azure.workload.identity/client-id: <CLIENT_ID>");
  else if (platform === "gke") L.push("  # Uncomment for GKE Workload Identity:", "  # annotations:", `  #   iam.gke.io/gcp-service-account: ${N}@PROJECT.iam.gserviceaccount.com`);
  L.push("");

  // ClusterRole — aligned with deploy.sh agentic-ai-agent-reader
  L.push("---", "apiVersion: rbac.authorization.k8s.io/v1", "kind: ClusterRole", "metadata:", `  name: ${N}-reader`, "  labels:", `    app.kubernetes.io/name: ${N}`, "rules:");
  L.push('  - apiGroups: [""]', "    resources: [nodes, pods, pods/log, services, namespaces, events, resourcequotas, limitranges, configmaps, secrets, serviceaccounts, persistentvolumeclaims, persistentvolumes, endpoints, replicationcontrollers]", '    verbs: [get, list, watch]');
  L.push('  - apiGroups: [apps]', "    resources: [deployments, replicasets, statefulsets, daemonsets]", '    verbs: [get, list, watch]');
  L.push('  - apiGroups: [batch]', "    resources: [jobs, cronjobs]", '    verbs: [get, list, watch]');
  L.push('  - apiGroups: [autoscaling]', "    resources: [horizontalpodautoscalers]", '    verbs: [get, list, watch]');
  L.push('  - apiGroups: [rbac.authorization.k8s.io]', "    resources: [roles, rolebindings, clusterroles, clusterrolebindings]", '    verbs: [get, list]');
  L.push('  - apiGroups: [networking.k8s.io]', "    resources: [networkpolicies, ingresses, ingressclasses]", '    verbs: [get, list]');
  L.push('  - apiGroups: [policy]', "    resources: [poddisruptionbudgets]", '    verbs: [get, list]');
  L.push('  - apiGroups: [storage.k8s.io]', "    resources: [storageclasses, volumeattachments, csidrivers]", '    verbs: [get, list, watch]');
  L.push('  - apiGroups: [metrics.k8s.io]', "    resources: [nodes, pods]", '    verbs: [get, list]');
  L.push('  - apiGroups: [apiextensions.k8s.io]', "    resources: [customresourcedefinitions]", '    verbs: [get, list]');
  L.push('  - apiGroups: [apiregistration.k8s.io]', "    resources: [apiservices]", '    verbs: [get, list]');
  // Self-update
  L.push('  - apiGroups: [apps]', "    resources: [deployments]", `    resourceNames: [${N}]`, '    verbs: [patch]');
  L.push('  - apiGroups: [rbac.authorization.k8s.io]', "    resources: [clusterroles]", `    resourceNames: [${N}-reader]`, '    verbs: [update, patch]');
  // Third-party
  L.push('  - apiGroups: [argoproj.io]', "    resources: [applications, appprojects, applicationsets]", '    verbs: [get, list, watch]');
  L.push('  - apiGroups: [velero.io]', "    resources: [backups, schedules, restores, backupstoragelocations]", '    verbs: [get, list]');
  L.push('  - apiGroups: [aquasecurity.github.io]', "    resources: [vulnerabilityreports, configauditreports]", '    verbs: [get, list]');

  if (platform === "openshift") {
    L.push('  - apiGroups: [config.openshift.io]', "    resources: [clusterversions, clusteroperators, infrastructures, oauths, ingresses, networks, proxies, schedulers, apiservers]", '    verbs: [get, list]');
    L.push('  - apiGroups: [config.openshift.io]', "    resources: [clusterversions]", '    verbs: [patch, update]');
    L.push('  - apiGroups: [route.openshift.io]', "    resources: [routes]", '    verbs: [get, list]');
    L.push('  - apiGroups: [apps.openshift.io]', "    resources: [deploymentconfigs]", '    verbs: [get, list]');
    L.push('  - apiGroups: [project.openshift.io]', "    resources: [projects]", '    verbs: [get, list]');
    L.push('  - apiGroups: [image.openshift.io]', "    resources: [imagestreams, imagestreamtags]", '    verbs: [get, list, watch]');
    L.push('  - apiGroups: [build.openshift.io]', "    resources: [builds, buildconfigs]", '    verbs: [get, list, watch]');
    L.push('  - apiGroups: [security.openshift.io]', "    resources: [securitycontextconstraints]", '    verbs: [get, list]');
    L.push('  - apiGroups: [operators.coreos.com]', "    resources: [subscriptions, clusterserviceversions, installplans, operatorgroups, catalogsources]", '    verbs: [get, list, watch]');
    L.push('  - apiGroups: [operators.coreos.com]', "    resources: [installplans]", '    verbs: [patch, update]');
    L.push('  - apiGroups: [packages.operators.coreos.com]', "    resources: [packagemanifests]", '    verbs: [get, list]');
    L.push('  - apiGroups: [machine.openshift.io]', "    resources: [machines, machinesets, machinehealthchecks]", '    verbs: [get, list]');
    L.push('  - apiGroups: [machineconfiguration.openshift.io]', "    resources: [machineconfigs, machineconfigpools]", '    verbs: [get, list]');
    L.push('  - apiGroups: [monitoring.coreos.com]', "    resources: [prometheuses, alertmanagers, servicemonitors, prometheusrules, podmonitors]", '    verbs: [get, list]');
    L.push('  - apiGroups: [compliance.openshift.io]', "    resources: [compliancesuites, compliancescans, profiles, profilebundles, compliancecheckresults]", '    verbs: [get, list]');
    L.push('  - apiGroups: [user.openshift.io]', "    resources: [users, groups, identities]", '    verbs: [get, list]');
    L.push('  - apiGroups: [quota.openshift.io]', "    resources: [clusterresourcequotas]", '    verbs: [get, list]');
    L.push('  - apiGroups: [tekton.dev]', "    resources: [pipelines, pipelineruns, tasks, taskruns]", '    verbs: [get, list, watch]');
    L.push('  - apiGroups: [authorization.k8s.io]', "    resources: [subjectaccessreviews]", '    verbs: [create]');
    L.push('  - apiGroups: [secscan.quay.redhat.com]', "    resources: [imagemanifestvulns]", '    verbs: [get, list]');
  }
  if (platform === "rancher") {
    L.push('  - apiGroups: [management.cattle.io]', "    resources: [clusters, nodes]", '    verbs: [get, list, watch]');
    L.push('  - apiGroups: [fleet.cattle.io]', "    resources: [bundles, gitrepos]", '    verbs: [get, list]');
  }
  if (platform === "eks") L.push('  - apiGroups: [eks.amazonaws.com]', '    resources: ["*"]', '    verbs: [get, list]');
  if (platform === "gke") L.push('  - apiGroups: [cloud.google.com]', '    resources: ["*"]', '    verbs: [get, list]');
  // Remediation (matches deploy.sh)
  L.push('  - apiGroups: [""]', "    resources: [pods]", '    verbs: [delete]');
  L.push('  - apiGroups: [""]', "    resources: [nodes]", '    verbs: [patch, update]');
  L.push('  - apiGroups: [""]', "    resources: [pods/eviction]", '    verbs: [create]');
  L.push('  - apiGroups: [""]', "    resources: [persistentvolumeclaims]", '    verbs: [patch, update]');
  L.push('  - apiGroups: [apps]', "    resources: [deployments, deployments/scale, statefulsets/scale]", '    verbs: [patch, update]');
  L.push('  - apiGroups: [certificates.k8s.io]', "    resources: [certificatesigningrequests/status]", '    verbs: [update]');
  L.push('  - apiGroups: [snapshot.storage.k8s.io]', "    resources: [volumesnapshots]", '    verbs: [create]');
  L.push("");

  // ClusterRoleBinding
  L.push("---", "apiVersion: rbac.authorization.k8s.io/v1", "kind: ClusterRoleBinding", "metadata:", `  name: ${N}-reader-binding`, "  labels:", `    app.kubernetes.io/name: ${N}`, "roleRef:", "  apiGroup: rbac.authorization.k8s.io", "  kind: ClusterRole", `  name: ${N}-reader`, "subjects:", "  - kind: ServiceAccount", `    name: ${N}`, `    namespace: ${ns}`);
  L.push("");

  // ConfigMap — spoke mode (stateless, no DB, phones home to hub)
  L.push("---", "apiVersion: v1", "kind: ConfigMap", "metadata:", `  name: ${N}-config`, `  namespace: ${ns}`, "  labels:", `    app.kubernetes.io/name: ${N}`, "data:");
  const spokeUrl = `http://${N}.${ns}.svc.cluster.local:3000`;
  L.push('  MCP_MODE: "spoke"', '  MCP_TRANSPORT: "sse"', '  MCP_SERVER_PORT: "3000"', '  LOG_LEVEL: "info"', `  HUB_URL: "${serverUrl}"`, `  CLUSTER_NAME: "${safeName}"`, `  CLUSTER_PLATFORM: "${platform}"`, `  DEPLOYMENT_NAME: "${N}"`, `  MCP_NAMESPACE: "${ns}"`, '  AUTH_MODE: "none"', '  EMERGENCY_AUTO_FIX: "false"', '  ALLOW_PRIVATE_CLUSTER_IPS: "true"', '  HUB_TLS_SKIP_VERIFY: "true"', `  SPOKE_EXTERNAL_URL: "${spokeUrl}"`, `  ALLOW_REMOTE_ACTIONS: "${allowActions ? "true" : "false"}"`);
  if (apiUrl) L.push(`  API_SERVER_URL: "${apiUrl}"`);
  L.push("");

  // Secret (name matches deploy.sh: -secrets plural)
  L.push("---", "apiVersion: v1", "kind: Secret", "metadata:", `  name: ${N}-secrets`, `  namespace: ${ns}`, "  labels:", `    app.kubernetes.io/name: ${N}`, "type: Opaque", "stringData:", `  MCP_API_TOKEN: ""`, `  HUB_API_TOKEN: "${hubToken || ""}"`, `  AGENT_ID: "${safeName}"`);
  L.push("");

  // Deployment — spoke mode (stateless, phones home to hub)
  L.push("---", "apiVersion: apps/v1", "kind: Deployment", "metadata:", `  name: ${N}`, `  namespace: ${ns}`, "  labels:", `    app.kubernetes.io/name: ${N}`, "    app.kubernetes.io/component: spoke", "    app.kubernetes.io/part-of: tcs-agentic-ai", "spec:", "  replicas: 1", "  selector:", "    matchLabels:", `      app.kubernetes.io/name: ${N}`, "  template:", "    metadata:", "      labels:", `        app.kubernetes.io/name: ${N}`, '        tcs.com/mcp-mode: spoke', `        tcs.com/cluster-name: "${safeName}"`, "    spec:", `      serviceAccountName: ${N}`);
  L.push("      securityContext:", "        runAsNonRoot: true", "        seccompProfile:", "          type: RuntimeDefault");
  L.push("      containers:", `        - name: ${N}`, `          image: ${AGENT_IMAGE}`, "          imagePullPolicy: Always", "          ports:", "            - containerPort: 3000", "              name: http", "          envFrom:", "            - configMapRef:", `                name: ${N}-config`, "            - secretRef:", `                name: ${N}-secrets`, "          env:", "            - name: NODE_EXTRA_CA_CERTS", '              value: "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"', "            - name: NODE_OPTIONS", '              value: "--max-old-space-size=768"');
  L.push("          resources:", "            requests:", "              cpu: 100m", "              memory: 512Mi", "            limits:", "              cpu: 500m", "              memory: 1Gi");
  L.push("          securityContext:", "            allowPrivilegeEscalation: false", "            readOnlyRootFilesystem: true", "            capabilities:", "              drop:", "                - ALL");
  L.push("          volumeMounts:", "            - name: tmp", "              mountPath: /tmp", "            - name: data", "              mountPath: /data");
  L.push("          readinessProbe:", "            httpGet:", "              path: /readyz", "              port: 3000", "            initialDelaySeconds: 5", "            periodSeconds: 10");
  L.push("          livenessProbe:", "            httpGet:", "              path: /healthz", "              port: 3000", "            initialDelaySeconds: 10", "            periodSeconds: 30");
  L.push("      volumes:", "        - name: tmp", "          emptyDir: {}", "        - name: data", "          emptyDir: {}");
  L.push("");

  // Service
  L.push("---", "apiVersion: v1", "kind: Service", "metadata:", `  name: ${N}`, `  namespace: ${ns}`, "  labels:", `    app.kubernetes.io/name: ${N}`, "spec:", "  selector:", `    app.kubernetes.io/name: ${N}`, "  ports:", "    - port: 3000", "      targetPort: 3000", "      name: http");
  L.push("");

  // Route / Ingress
  if (platform === "openshift") {
    L.push("---", "apiVersion: route.openshift.io/v1", "kind: Route", "metadata:", `  name: ${N}`, `  namespace: ${ns}`, "  labels:", `    app.kubernetes.io/name: ${N}`, "  annotations:", "    haproxy.router.openshift.io/timeout: 600s", "    haproxy.router.openshift.io/timeout-tunnel: 600s", "spec:", "  to:", "    kind: Service", `    name: ${N}`, "  port:", "    targetPort: http", "  tls:", "    termination: edge", "    insecureEdgeTerminationPolicy: Redirect");
  } else {
    L.push("# Uncomment to expose via Ingress:", "# ---", "# apiVersion: networking.k8s.io/v1", "# kind: Ingress", "# metadata:", `#   name: ${N}`, `#   namespace: ${ns}`);
    if (platform === "eks") L.push("#   annotations:", "#     kubernetes.io/ingress.class: alb");
    else if (platform === "gke") L.push("#   annotations:", "#     kubernetes.io/ingress.class: gce");
    else if (platform === "aks") L.push("#   annotations:", "#     kubernetes.io/ingress.class: azure/application-gateway");
    else L.push("#   annotations:", "#     kubernetes.io/ingress.class: nginx");
    L.push("# spec:", "#   rules:", `#     - host: ${N}.${safeName}.local`, "#       http:", "#         paths:", "#           - path: /", "#             pathType: Prefix", "#             backend:", "#               service:", `#                 name: ${N}`, "#                 port:", "#                   number: 3000");
  }
  L.push("");
  return L.join("\n");
}


// ─── Connect Cluster Modal ──────────────────────────────────────────────
function ConnectClusterModal({ open, onClose, onConnected, editCluster }) {
  const [step, setStep] = useState("platform"); // platform | form | yaml
  const [platform, setPlatform] = useState(null);
  const [name, setName] = useState("");
  const [apiUrl, setApiUrl] = useState("");
  const [token, setToken] = useState("");
  const [authTab, setAuthTab] = useState("hubtoken"); // hubtoken | token | kubeconfig
  const [allowActions, setAllowActions] = useState(false);
  const [kcParsed, setKcParsed] = useState(null);
  const [status, setStatus] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [agentStatus, setAgentStatus] = useState(null); // null | "polling" | "live" | "registered" | "error"
  const [agentDetail, setAgentDetail] = useState("");
  const [hubToken, setHubToken] = useState("");
  const pollRef = useRef(null);
  const isEdit = !!editCluster;
  const fileRef = useRef(null);

  // The install file carries a credential for this cluster alone, and the
  // one-liner a single-use code; the hub token is never handed to the browser.
  const [install, setInstall] = useState(null); // { code, expiresAt } | { error }
  const [nowTick, setNowTick] = useState(Date.now());
  const requestInstall = useCallback(async () => {
    if (!name.trim() || !platform) return;
    try {
      const r = await fetch("/api/security/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clusterName: name.trim(), platform, allowActions, apiUrl: apiUrl || "" }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(r.status === 403 ? "Only an admin can create install codes. Ask an admin to connect this cluster." : (d.error || `HTTP ${r.status}`));
      setHubToken(d.credential || "");
      setInstall({ code: d.code, expiresAt: d.expiresAt });
    } catch (e) {
      setHubToken("");
      setInstall({ error: e.message });
    }
  }, [name, platform, allowActions, apiUrl]);
  useEffect(() => {
    if (step === "yaml") requestInstall();
    else setInstall(null);
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (step !== "yaml" || !install?.expiresAt) return undefined;
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [step, install?.expiresAt]);
  const codeLeft = install?.expiresAt ? Math.max(0, Math.floor((Date.parse(install.expiresAt) - nowTick) / 1000)) : 0;

  useEffect(() => {
    if (step !== "yaml" || !name.trim()) { setAgentStatus(null); return; }
    setAgentStatus("polling");
    setAgentDetail("Waiting for agent to connect...");
    let cancelled = false;
    const safeName = name.trim().replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase();
    const poll = async () => {
      try {
        const res = await fetch("/api/agent/status");
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const agents = data.agents || data || [];
        const match = agents.find(a => {
          const n = (a.name || "").toLowerCase();
          const cn = (a.clusterName || "").toLowerCase();
          return n === safeName || cn === safeName;
        });
        if (!match) {
          setAgentStatus("polling");
          setAgentDetail("Agent not yet detected. Deploy the YAML and wait...");
          return;
        }
        const s = match.status || match.state;
        if (s === "live" || s === "active" || s === "connected") {
          setAgentStatus("live");
          setAgentDetail("Agent connected and reporting! Cluster is active.");
          if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
        } else if (s === "registered" || s === "waiting") {
          setAgentStatus("registered");
          setAgentDetail("Cluster registered. Waiting for agent pod to start and connect...");
        } else if (s === "stale") {
          setAgentStatus("registered");
          setAgentDetail("Agent heartbeat stale. Check if the pod is running.");
        } else {
          setAgentStatus("registered");
          setAgentDetail(`Agent status: ${s}. Waiting for connection...`);
        }
      } catch { if (!cancelled) { setAgentStatus("polling"); setAgentDetail("Checking agent status..."); } }
    };
    poll();
    pollRef.current = setInterval(poll, 5000);
    return () => { cancelled = true; if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };
  }, [step, name]);

  const reset = useCallback(() => {
    if (editCluster) {
      setStep("form");
      setPlatform(editCluster.platform || "k8s");
      setName(editCluster.name || "");
      setApiUrl(editCluster.apiUrl || "");
      setToken("");
      setAuthTab("token");
      setAllowActions(false);
      setKcParsed(null);
      setStatus(null);
      setConnecting(false);
    } else {
      setStep("platform"); setPlatform(null); setName(""); setApiUrl("");
      setToken(""); setAuthTab("token"); setAllowActions(false); setKcParsed(null);
      setStatus(null); setConnecting(false);
    }
  }, [editCluster]);

  useEffect(() => { if (open) reset(); }, [open, reset]);

  const yaml = useMemo(() => {
    if (!platform) return "";
    return generateAgentYAML(platform, name, apiUrl, allowActions, hubToken);
  }, [platform, name, apiUrl, allowActions, hubToken]);

  const handleFileUpload = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target.result;
      setToken(text);
      const parsed = parseKubeconfig(text);
      if (parsed) {
        setKcParsed(parsed);
        if (parsed.server && !apiUrl) setApiUrl(parsed.server);
        showToast("Kubeconfig parsed — server & token extracted", "ok");
      } else {
        showToast("Could not parse kubeconfig — check file format", "err");
      }
    };
    reader.readAsText(file);
  }, [apiUrl]);

  const handleTokenPaste = useCallback((val) => {
    setToken(val);
    const parsed = parseKubeconfig(val);
    if (parsed) {
      setKcParsed(parsed);
      if (parsed.server) setApiUrl(parsed.server);
    } else {
      setKcParsed(null);
    }
  }, []);

  const handleConnect = useCallback(async () => {
    let finalToken = token;
    let finalUrl = apiUrl;
    const isHubTokenMode = authTab === "hubtoken";
    if (kcParsed) {
      if (kcParsed.server && !finalUrl) finalUrl = kcParsed.server;
      if (kcParsed.token) finalToken = kcParsed.token;
    }
    if (!name.trim()) { setStatus({ type: "err", msg: "Please enter a cluster name" }); return; }
    if (!isHubTokenMode && !finalUrl.trim()) { setStatus({ type: "err", msg: "Please enter the API server URL" }); return; }

    setConnecting(true);
    setStatus({ type: "info", msg: isHubTokenMode ? "Registering cluster for spoke deployment…" : "Testing connection to cluster API…" });
    try {
      const res = await fetch("/api/hub/clusters", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          platform,
          apiUrl: (finalUrl || "").trim() || undefined,
          token: isHubTokenMode ? undefined : finalToken,
          spokeMode: isHubTokenMode || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to register cluster");

      if (isHubTokenMode) {
        setStatus({ type: "ok", msg: "Cluster registered! Run the command below on the cluster: it installs the agent with a credential made for this cluster only." });
      } else if (data.connectionTest?.ok) {
        setStatus({ type: "ok", msg: "Cluster registered and API reachable! Deploy the agent YAML to enable real-time monitoring." });
      } else {
        setStatus({ type: "ok", msg: "Cluster registered! Direct API not available (expected for remote). Deploy the agent YAML to establish the MCP bridge." });
      }
      setStep("yaml");
      if (onConnected) onConnected();
    } catch (err) {
      setStatus({ type: "err", msg: err.message });
    } finally {
      setConnecting(false);
    }
  }, [name, apiUrl, token, platform, authTab, kcParsed, onConnected]);

  const downloadYAML = useCallback(() => {
    const blob = new Blob([yaml], { type: "application/x-yaml" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `agentic-ai-agent-${platform || "k8s"}.yaml`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, [yaml, platform]);

  const copyYAML = useCallback(() => {
    navigator.clipboard.writeText(yaml).then(
      () => showToast("YAML copied to clipboard", "ok"),
      () => showToast("Copy failed", "err")
    );
  }, [yaml]);

  if (!open) return null;

  const pInfo = platform ? PLATFORMS[platform] : null;

  const STEP_LIST = [
    { id: "platform", num: 1, label: "Platform" },
    { id: "form", num: 2, label: "Configure" },
    { id: "review", num: 3, label: "Review" },
    { id: "yaml", num: 4, label: "Deploy" },
  ];
  const stepIdx = STEP_LIST.findIndex(s => s.id === step);

  const goBack = () => {
    if (step === "yaml") setStep("review");
    else if (step === "review") setStep("form");
    else if (step === "form") setStep("platform");
  };

  const hubUrl = window.location.origin;
  const cliTool = PLATFORMS[platform]?.cli || "kubectl";
  const safeClusterName = (name || "cluster").replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase();
  const curlCmd = install?.code
    ? `curl -fsSL "${hubUrl}/api/agent/yaml/${encodeURIComponent(safeClusterName)}?code=${install.code}" | ${cliTool} apply -f -`
    : "";

  // A plain function, not a hook: this runs after `if (!open) return null`.
  const copyCurl = () => {
    navigator.clipboard.writeText(curlCmd).then(
      () => showToast("Command copied to clipboard", "ok"),
      () => showToast("Copy failed", "err")
    );
  };

  // Portal to document.body — the `.cluster-picker > *` rule forces
  // `position: relative; z-index: 1` on direct children, trapping this
  // fixed-position overlay in a low stacking context. Portal escapes it.
  const portalTarget = typeof document !== "undefined" ? document.body : null;
  if (!portalTarget) return null;

  return createPortal(
    <div className="ccm-overlay" onClick={onClose}>
      <div className="ccm" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="ccm-header">
          <div className="ccm-header-left">
            {step !== "platform" && (
              <button className="ccm-back" onClick={goBack}>←</button>
            )}
            <h2>
              {step === "platform" && "Connect New Cluster"}
              {step === "form" && pInfo && <><span style={{ color: pInfo.color }}>{pInfo.icon}</span>{" "}{isEdit ? "Edit" : "Connect"} {pInfo.name} Cluster</>}
              {step === "review" && "Review Configuration"}
              {step === "yaml" && "Deploy Agent"}
            </h2>
          </div>
          <button className="ccm-close" onClick={onClose}>×</button>
        </div>

        {/* Step Progress Bar */}
        <div className="ccm-steps">
          {STEP_LIST.map((s, i) => {
            const done = i < stepIdx;
            const active = i === stepIdx;
            return (
              <div key={s.id} className={"ccm-step" + (done ? " done" : "") + (active ? " active" : "")}>
                <div className="ccm-step-circle">{done ? "✓" : s.num}</div>
                <span className="ccm-step-label">{s.label}</span>
                {i < STEP_LIST.length - 1 && <div className={"ccm-step-line" + (done ? " done" : "")} />}
              </div>
            );
          })}
        </div>

        {/* Step 1: Platform Selection */}
        {step === "platform" && (
          <div className="ccm-body">
            <p className="ccm-desc">Select the Kubernetes distribution of the cluster you want to connect.</p>
            <div className="ccm-platform-grid">
              {Object.entries(PLATFORMS).map(([key, p]) => (
                <button
                  key={key}
                  className="ccm-platform-card"
                  style={{ "--plat-color": p.color }}
                  onClick={() => { setPlatform(key); setStep("form"); }}
                >
                  <span className="ccm-plat-icon">{p.icon}</span>
                  <span className="ccm-plat-name">{p.name}</span>
                  <span className="ccm-plat-cli">{p.cli}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Step 2: Connection Form */}
        {step === "form" && (
          <div className="ccm-body">
            <div className="ccm-form">
              <div className="ccm-field">
                <label>Cluster Name</label>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. production-east" autoFocus readOnly={isEdit} style={isEdit ? { opacity: .6, cursor: "not-allowed" } : undefined} />
              </div>
              <div className="ccm-field">
                <label>API Server URL {authTab === "hubtoken" && <span className="ccm-optional">(optional for spoke mode)</span>}</label>
                <input type="text" value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} placeholder={authTab === "hubtoken" ? "Optional — spoke agent connects to hub" : "https://api.cluster.example.com:6443"} />
              </div>

              {/* Auth tabs */}
              <div className="ccm-auth">
                <div className="ccm-auth-tabs">
                  <button className={"ccm-auth-tab" + (authTab === "hubtoken" ? " active" : "")} onClick={() => setAuthTab("hubtoken")}>Own Credential (Recommended)</button>
                  <button className={"ccm-auth-tab" + (authTab === "token" ? " active" : "")} onClick={() => setAuthTab("token")}>Bearer Token</button>
                  <button className={"ccm-auth-tab" + (authTab === "kubeconfig" ? " active" : "")} onClick={() => setAuthTab("kubeconfig")}>Kubeconfig</button>
                </div>

                {authTab === "hubtoken" && (
                  <div className="ccm-field">
                    <label>Cluster credential</label>
                    <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: 8, padding: "12px 16px", fontSize: 13, color: "#166534", marginBottom: 8 }}>
                      The hub creates a credential for this cluster alone and puts it in the generated YAML. It can join this cluster and nothing else, and it can be revoked without touching other clusters. The hub token is never included.
                    </div>
                  </div>
                )}

                {authTab === "token" && (
                  <div className="ccm-field">
                    <label>Bearer Token <span className="ccm-optional">(optional — agent uses SA token by default)</span></label>
                    <input type="password" value={token} onChange={(e) => handleTokenPaste(e.target.value)} placeholder="sha256~xxxxxxxxxxxxxxxxxxxxxxxx" />
                  </div>
                )}

                {authTab === "kubeconfig" && (
                  <div className="ccm-kubeconfig">
                    <div className="ccm-field">
                      <label>Upload Kubeconfig File</label>
                      <div className="ccm-file-row">
                        <button className="ccm-file-btn" onClick={() => fileRef.current?.click()}>Choose File</button>
                        <span className="ccm-file-name">{kcParsed ? "Parsed successfully" : "No file selected"}</span>
                        <input ref={fileRef} type="file" accept=".yaml,.yml,.conf,.config,.kubeconfig,*" style={{ display: "none" }} onChange={handleFileUpload} />
                      </div>
                    </div>
                    <div className="ccm-field">
                      <label>Or Paste Kubeconfig YAML</label>
                      <textarea rows={5} value={token} onChange={(e) => handleTokenPaste(e.target.value)} placeholder={"apiVersion: v1\nkind: Config\nclusters:\n  - cluster:\n      server: https://...\nusers:\n  - user:\n      token: sha256~..."} />
                    </div>
                    {kcParsed && (
                      <div className="ccm-kc-banner">
                        <span className="ccm-kc-ok">✓</span>
                        <span>Extracted: server={kcParsed.server || "—"}, token={kcParsed.token ? "present" : "none"}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Allow actions */}
              <label className="ccm-checkbox">
                <input type="checkbox" checked={allowActions} onChange={(e) => setAllowActions(e.target.checked)} />
                <span>Enable remote actions (scale, restart, cordon) from hub AI Chat</span>
              </label>

              {/* Actions */}
              <div className="ccm-actions">
                <button className="ccm-connect-btn" onClick={() => { if (!name.trim()) { setStatus({ type: "err", msg: "Please enter a cluster name" }); return; } setStep("review"); }}>
                  Next: Review
                </button>
              </div>

              {status && (
                <div className={"ccm-status ccm-status-" + status.type}>{status.msg}</div>
              )}
            </div>
          </div>
        )}

        {/* Step 3: Review */}
        {step === "review" && (
          <div className="ccm-body">
            <div className="ccm-review">
              <div className="ccm-review-card">
                <div className="ccm-review-header">
                  {pInfo && <span style={{ fontSize: 28 }}>{pInfo.icon}</span>}
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 16 }}>{name || "—"}</div>
                    <div style={{ fontSize: 12, color: "var(--text2)" }}>{pInfo?.name || platform} Cluster</div>
                  </div>
                </div>
                <div className="ccm-review-grid">
                  <div className="ccm-review-item">
                    <span className="ccm-review-label">Platform</span>
                    <span className="ccm-review-value" style={{ color: pInfo?.color }}>{pInfo?.name || platform}</span>
                  </div>
                  <div className="ccm-review-item">
                    <span className="ccm-review-label">API Server</span>
                    <span className="ccm-review-value" style={{ fontFamily: "'SF Mono', 'Fira Code', monospace", fontSize: 11 }}>{apiUrl || "Auto-detect via agent"}</span>
                  </div>
                  <div className="ccm-review-item">
                    <span className="ccm-review-label">Authentication</span>
                    <span className="ccm-review-value">{token ? (kcParsed ? "Kubeconfig" : "Bearer Token") : "ServiceAccount (in-cluster)"}</span>
                  </div>
                  <div className="ccm-review-item">
                    <span className="ccm-review-label">Remote Actions</span>
                    <span className="ccm-review-value" style={{ color: allowActions ? "var(--ok)" : "var(--text2)" }}>{allowActions ? "Enabled" : "Disabled"}</span>
                  </div>
                  <div className="ccm-review-item">
                    <span className="ccm-review-label">CLI Tool</span>
                    <span className="ccm-review-value" style={{ fontFamily: "'SF Mono', 'Fira Code', monospace" }}>{cliTool}</span>
                  </div>
                  <div className="ccm-review-item">
                    <span className="ccm-review-label">Agent Namespace</span>
                    <span className="ccm-review-value" style={{ fontFamily: "'SF Mono', 'Fira Code', monospace", fontSize: 11 }}>{PLATFORMS[platform]?.ns || "openshift-mcp"}</span>
                  </div>
                </div>

                <div className="ccm-review-what">
                  <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 6, color: "var(--text)" }}>What will be created:</div>
                  <div className="ccm-review-resources">
                    <span>Namespace</span><span>ServiceAccount</span><span>ClusterRole</span><span>ClusterRoleBinding</span>
                    <span>ConfigMap</span><span>Secret</span><span>Deployment</span><span>Service</span>
                    {platform === "openshift" && <span>Route</span>}
                  </div>
                </div>
              </div>

              {status && (
                <div className={"ccm-status ccm-status-" + status.type} style={{ marginTop: 12 }}>{status.msg}</div>
              )}

              <div className="ccm-actions" style={{ marginTop: 16 }}>
                <button className="ccm-connect-btn" onClick={handleConnect} disabled={connecting}>
                  {connecting ? "Registering…" : isEdit ? "Update & Register" : "Register Cluster"}
                </button>
                <button className="ccm-yaml-btn" onClick={() => setStep("yaml")}>Skip to YAML</button>
              </div>
            </div>
          </div>
        )}

        {/* Step 4: Deploy Agent */}
        {step === "yaml" && (
          <div className="ccm-body">
            {status && (
              <div className={"ccm-status ccm-status-" + status.type} style={{ marginBottom: 12 }}>{status.msg}</div>
            )}

            {/* Quick Deploy — curl one-liner */}
            <div className="ccm-deploy-section">
              <div className="ccm-deploy-header">
                <span style={{ fontSize: 16 }}>&#9889;</span>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Quick Deploy (One Command)</span>
              </div>
              <p className="ccm-deploy-desc">Run this on {name.trim() || "the target cluster"} (logged in with {cliTool} as cluster-admin) to download and apply the agent YAML in one step:</p>
              {install?.error ? (
                <div className="ccm-sec-err">{install.error}</div>
              ) : !install?.code ? (
                <div className="ccm-deploy-desc">Creating a one-time code…</div>
              ) : (
                <>
                  <div className="ccm-curl-box">
                    <code>{curlCmd}</code>
                    <button className="ccm-curl-copy" onClick={copyCurl} title="Copy command" disabled={codeLeft <= 0}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
                    </button>
                  </div>
                  <div className="ccm-sec-chips">
                    <span className="ccm-sec-chip">One-time code</span>
                    <span className={"ccm-sec-chip" + (codeLeft > 0 ? "" : " red")}>{codeLeft > 0 ? `Expires in ${Math.floor(codeLeft / 60)}:${String(codeLeft % 60).padStart(2, "0")}` : "Expired"}</span>
                    <span className="ccm-sec-chip">{safeClusterName} only</span>
                    <span className="ccm-sec-chip green">Hub token not included</span>
                    <button type="button" className="ccm-sec-chip btn" onClick={requestInstall}>New code ↻</button>
                  </div>
                </>
              )}
              <div className="ccm-sec-note">
                <span>✓</span>
                <div>The install file carries a credential made for <b>{safeClusterName}</b> alone. It can join this cluster and nothing else, and it can be revoked without touching other clusters. The command stops working once it is used.</div>
              </div>
            </div>

            {/* OR separator */}
            <div className="ccm-or-divider"><span>OR</span></div>

            {/* Manual Deploy — download/copy YAML */}
            <div className="ccm-deploy-section">
              <div className="ccm-deploy-header">
                <span style={{ fontSize: 16 }}>&#128196;</span>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Manual Deploy</span>
              </div>
              <div className="ccm-yaml-header">
                <span className="ccm-yaml-filename">agentic-ai-agent-{platform || "k8s"}.yaml</span>
                <div className="ccm-yaml-actions">
                  <button className="ccm-copy-btn" onClick={copyYAML}>Copy YAML</button>
                  <button className="ccm-download-btn" onClick={downloadYAML}>Download</button>
                </div>
              </div>
              <pre className="ccm-yaml-block" style={{ maxHeight: 220 }}><code>{yaml}</code></pre>
              <div className="ccm-yaml-instructions">
                <h4>Then apply:</h4>
                <code className="ccm-cmd">{cliTool} apply -f agentic-ai-agent-{platform || "k8s"}.yaml</code>
              </div>
            </div>

            {/* Live Agent Status Tracker */}
            <div className="ccm-agent-tracker">
              <div className="ccm-tracker-header">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Agent Connection Status</span>
              </div>
              <div className="ccm-tracker-steps">
                <div className={"ccm-tracker-step" + (agentStatus ? " done" : " active")}>
                  <span className={"ccm-tracker-dot" + (agentStatus ? " dot-ok" : " dot-pulse")} />
                  <span>Cluster registered in hub</span>
                </div>
                <div className={"ccm-tracker-step" + (agentStatus === "live" ? " done" : agentStatus === "registered" ? " active" : "")}>
                  <span className={"ccm-tracker-dot" + (agentStatus === "live" ? " dot-ok" : agentStatus === "registered" ? " dot-pulse" : "")} />
                  <span>Agent pod deployed &amp; reporting</span>
                </div>
                <div className={"ccm-tracker-step" + (agentStatus === "live" ? " done" : "")}>
                  <span className={"ccm-tracker-dot" + (agentStatus === "live" ? " dot-ok" : "")} />
                  <span>Full telemetry active</span>
                </div>
              </div>
              <div className={"ccm-tracker-msg ccm-tracker-" + (agentStatus || "polling")}>
                {agentStatus === "live" && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" strokeWidth="2.5" strokeLinecap="round"><path d="M20 6L9 17l-5-5"/></svg>}
                {agentStatus === "polling" && <span className="ccm-tracker-spinner" />}
                {agentStatus === "registered" && <span className="ccm-tracker-spinner" />}
                <span>{agentDetail}{agentStatus !== "live" ? " Starts in Monitor: logs unauthenticated calls, blocks nothing." : ""}</span>
              </div>
              {agentStatus === "live" && (
                <button className="ccm-tracker-done" onClick={onClose}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M20 6L9 17l-5-5"/></svg>
                  Done — Go to Dashboard
                </button>
              )}
            </div>

            {/* What happens next */}
            {agentStatus !== "live" && (
            <div className="ccm-next-steps">
              <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 8 }}>What happens next:</div>
              <div className="ccm-next-list">
                <div className="ccm-next-item"><span className="ccm-next-num">1</span><span>Agent pod starts in the target cluster</span></div>
                <div className="ccm-next-item"><span className="ccm-next-num">2</span><span>Connects back to this hub via WebSocket</span></div>
                <div className="ccm-next-item"><span className="ccm-next-num">3</span><span>Cluster card turns <strong style={{ color: "var(--ok)" }}>Active</strong> within 60 seconds</span></div>
                <div className="ccm-next-item"><span className="ccm-next-num">4</span><span>Full telemetry, AI Chat, and Fleet AI available</span></div>
              </div>
            </div>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}


// ─── Main View ──────────────────────────────────────────────────────────
export function ClusterPickerView({ onSelectCluster, onLogout, onOpenSettings, onOpenAgentRegistry, onOpenUserMgmt, onOpenAutomation, productLabel = false, onBack = null }) {
  const { enabled: ccEnabled } = useCommandCenterEnabled();
  const user = useAuthStore((s) => s.user);
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggle);
  const queryClient = useQueryClient();
  const [connectOpen, setConnectOpen] = useState(false);
  const [editCluster, setEditCluster] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [actionResult, setActionResult] = useState(null); // { title, cluster, loading, data, error }

  const refetchAgents = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["/api/agent/status"] });
  }, [queryClient]);

  // Display names for the cards ("Dell AI Factory - Private AI"); the cluster ID stays the key.
  const { data: labelData } = useQuery({
    queryKey: ["/api/cluster-labels"],
    queryFn: ({ signal }) => apiGet("/api/cluster-labels", { signal }),
    staleTime: 60_000,
  });
  const labels = labelData?.labels || {};
  const renameCluster = useCallback(async (id, shown) => {
    const v = window.prompt(`Display name for ${shown || id} (cluster ID ${id} does not change).\nLeave empty to show the default name.`, labels[id] || "");
    if (v === null) return;
    try {
      const r = await fetch("/api/cluster-labels", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cluster: id, label: v }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(j.error || "Could not rename the cluster", "err"); return; }
      showToast(j.label ? `Shown as "${j.label}"` : "Display name cleared", "ok");
      queryClient.invalidateQueries({ queryKey: ["/api/cluster-labels"] });
    } catch (e) { showToast("Error: " + e.message, "err"); }
  }, [labels, queryClient]);

  const { data: agentData } = useQuery({
    queryKey: ["/api/agent/status"],
    queryFn: ({ signal }) => apiGet("/api/agent/status", { signal }),
    staleTime: 10_000,
    refetchInterval: 15_000,
  });

  const { data: hubData, isError: hubError } = useQuery({
    queryKey: ["/api/cluster/summary", "local"],
    queryFn: ({ signal }) => apiGet("/api/cluster/summary", { signal }),
    staleTime: 15_000,
    retry: 1,
  });

  const remoteAgents = Array.isArray(agentData?.agents) ? agentData.agents : [];
  const hubMcpVersion = agentData?.hubVersion || null;
  // Prefer the control plane's explicit signal; fall back to summary success
  // for older server builds that don't send hubAgentDeployed.
  const hubAgentDeployed = agentData?.hubAgentDeployed !== undefined
    ? !!agentData.hubAgentDeployed
    : (!!hubData && !hubError);

  const lci = hubData || {};
  const isOCP = !!lci.isOpenShift;
  const hubPInfo = hubAgentDeployed ? getPlatformInfo(lci.platform) : getPlatformInfo(null);
  const hubVersion = hubAgentDeployed ? (isOCP ? (lci.cluster?.version || "--") : (lci.cluster?.kubernetesVersion || lci.cluster?.version || "--")) : "--";
  const hubNodes = hubAgentDeployed && lci.nodes ? `${lci.nodes.ready || 0}/${lci.nodes.total || 0}` : "--";
  const hubHealthData = hubAgentDeployed ? computeHealthScore({ nodes: lci.nodes, operators: lci.operators, pods: lci.pods }) : { score: 0, label: "--", color: "#64748b" };

  const handleConnected = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["/api/agent/status"] });
  }, [queryClient]);

  return (
    <div className="cluster-picker">
      {/* Header */}
      <div className="cp-header">
        {/* The same lockup as the login and the in-cluster header. It
            replaces a rainbow-striped circle that existed only here, and the
            "Enterprise Intelligence Platform" strapline that was retired on
            the login. */}
        {onBack && (
          <button className="back-pill cp-back" onClick={onBack} title="Back to all products" aria-label="Back to all products">
            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M8 1L3 6l5 5"/></svg>
          </button>
        )}
        <div className="cp-brand tcs-lock">
          <img className="tcs-lock-logo" src="/brand/tcs-logo-white.png"
               alt="Tata Consultancy Services" width="1000" height="238" />
          <span className="tcs-lock-rule" aria-hidden="true" />
          {productLabel
            ? <span className="pl-nm"><span className="tcs-lock-name">TCS Agentic AI for Hybrid Infrastructure</span><span className="pl-line ops"><i aria-hidden="true" />Agentic Operations</span></span>
            : <span className="tcs-lock-name">TCS Agentic AI for Hybrid Infrastructure</span>}
        </div>
        <div className="cp-user">
          <div className="cp-header-actions">
            {ccEnabled && !productLabel && (
              <button className="cc-launch" onClick={() => window.dispatchEvent(new Event("open-command-center"))}
                title="Private AI Factory — AI on your own GPUs: incidents, security and modernisation, live">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="4" width="19" height="13" rx="2" /><path d="M8 21h8M12 17v4" /><path d="M6 13l3-3 2.5 2.5L16 8l2 2" /></svg>
                Private AI Factory<span className="cc-launch-dot" aria-hidden="true" />
              </button>
            )}
            {onOpenAutomation && (
              <button className="cp-icon-btn" onClick={onOpenAutomation} title="Automation Hub — App Deployment & ServiceNow agents (fleet-wide)">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="4" y="8" width="16" height="11" rx="2" /><path d="M12 8V5" /><circle cx="12" cy="4" r="1.2" />
                  <circle cx="9" cy="13" r="1.1" /><circle cx="15" cy="13" r="1.1" /><line x1="8.5" y1="17" x2="15.5" y2="17" />
                </svg>
              </button>
            )}
            <button className="cp-icon-btn agents-icon-btn" onClick={onOpenAgentRegistry} title="Agent Registry">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="7" r="3" /><circle cx="5" cy="18" r="2.5" /><circle cx="19" cy="18" r="2.5" />
                <line x1="12" y1="10" x2="5" y2="15.5" /><line x1="12" y1="10" x2="19" y2="15.5" />
                <line x1="5" y1="15.5" x2="19" y2="15.5" strokeDasharray="2 2" opacity="0.5" />
              </svg>
              <span className="agents-icon-badge">{remoteAgents.length > 0 ? "!" : ""}</span>
            </button>
            <button className="cp-icon-btn" onClick={onOpenUserMgmt} title="User Management">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </button>
            <button className="cp-icon-btn" onClick={onOpenSettings} title="Settings">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
            <button className="cp-icon-btn" onClick={toggleTheme} title="Toggle theme">
              <span dangerouslySetInnerHTML={{ __html: theme === "light" ? "&#x2600;" : "&#x263E;" }} />
            </button>
          </div>
          {user && user.name !== "anonymous" && (
            <>
              <span className="cp-user-label">{user.display_name || user.name}</span>
              <button className="cp-logout-btn" onClick={onLogout}>Sign Out</button>
            </>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="cp-body">
        <div className="cp-title">Select a Cluster</div>
        <div className="cp-subtitle">Choose a Kubernetes cluster to manage. Each workspace is scoped to the selected cluster.</div>

        {!hubAgentDeployed && (
          <div style={{ maxWidth: 720, margin: "0 auto 20px", padding: "12px 18px", borderRadius: 10, background: "color-mix(in srgb, #6366f1 8%, transparent)", border: "1px solid color-mix(in srgb, #6366f1 25%, transparent)", fontSize: 13, color: "var(--text)", textAlign: "center" }}>
            <strong>This cluster's MCP agent is not deployed.</strong> Clusters appear here only when their agent pod is running and reporting live data.
            <div style={{ marginTop: 6, fontSize: 12, color: "var(--text2)" }}>
              Run <code style={{ background: "var(--surface2)", padding: "2px 8px", borderRadius: 4, fontSize: 11 }}>./deploy/mcp/deploy.sh --cluster-name hub-cluster</code> on this cluster to activate it.
            </div>
          </div>
        )}

        <div className={"cp-grid" + (!hubAgentDeployed && remoteAgents.length === 0 ? " cp-grid-empty" : "")}>
          {/* Hub cluster card — rendered only when this cluster's MCP agent pod
              is running and reporting, exactly like remote cluster cards. */}
          {hubAgentDeployed && (
          <div className="cp-card" onClick={() => onSelectCluster("local")}>
            <div className="cp-card-header">
              <HealthRing score={hubHealthData.score} icon={hubPInfo.icon} color={hubPInfo.color} />
              <div className="cp-card-info">
                <div className="cp-card-name" title={labels["hub-cluster"] ? `${labels["hub-cluster"]} (Hub Cluster)` : "Hub Cluster"}>{labels["hub-cluster"] || "Hub Cluster"} <span className="cp-card-primary-badge">PRIMARY</span></div>
                <div className="cp-card-platform">{hubPInfo.name}<ConnBadge type="direct" /></div>
              </div>
              <KebabMenu items={[
                { icon: "📊", label: "Status Check", action: async () => {
                  setActionResult({ title: "Status Check", cluster: "Hub Cluster", loading: true });
                  const r = await clusterAction("/api/cluster/summary", "GET");
                  setActionResult(prev => ({ ...prev, loading: false, data: r.ok ? r.data : null, error: r.ok ? null : (r.data?.error || r.error || "Failed") }));
                }},
                { icon: "🔍", label: "Verify Health", action: async () => {
                  setActionResult({ title: "Verify Health", cluster: "Hub Cluster", loading: true });
                  const r = await clusterAction("/api/cluster/health-check", "POST");
                  setActionResult(prev => ({ ...prev, loading: false, data: r.ok ? r.data : null, error: r.ok ? null : (r.data?.error || r.error || "Failed") }));
                }},
                { icon: "🚀", label: "Redeploy", action: async () => {
                  if (!window.confirm("Trigger a rollout restart on the Hub Cluster agent?\n\nThis will restart the agent pod.")) return;
                  setActionResult({ title: "Redeploy", cluster: "Hub Cluster", loading: true });
                  const r = await clusterAction("/api/cluster/redeploy", "POST");
                  setActionResult(prev => ({ ...prev, loading: false, data: r.ok ? r.data : null, error: r.ok ? null : (r.data?.error || r.error || "Failed") }));
                  if (r.ok) refetchAgents();
                }},
                { icon: "✏️", label: "Edit Settings", action: () => { onOpenSettings(); } },
                { sep: true },
                { icon: "🔒", label: "Sync RBAC", action: async () => {
                  setActionResult({ title: "Sync RBAC", cluster: "Hub Cluster", loading: true });
                  const r = await clusterAction("/api/cluster/rbac-sync", "POST");
                  setActionResult(prev => ({ ...prev, loading: false, data: r.ok ? r.data : null, error: r.ok ? null : (r.data?.error || r.error || "Failed") }));
                }},
                { icon: "🏷", label: "Rename (display name)", action: () => renameCluster("hub-cluster", "Hub Cluster") },
                { sep: true },
                { icon: "🗑", label: "Remove Cluster", danger: true, action: () => setConfirmDelete("hub-cluster") },
              ]} />
            </div>
            <div className="cp-card-status">
              <span className="cp-card-status-dot" style={{ background: "var(--ok)", animation: "pulse 2s infinite" }} />
              <span className="cp-card-status-label" style={{ color: "var(--ok)" }}>Active</span>
            </div>
            <HardwareRow compute={hubData?.compute} />
            <div className="cp-card-stats">
              <div className="cp-card-stat">
                <div className="cp-card-stat-val">{hubVersion}</div>
                <div className="cp-card-stat-lbl">Version</div>
              </div>
              <div className="cp-card-stat">
                <div className="cp-card-stat-val">{hubNodes}</div>
                <div className="cp-card-stat-lbl">Nodes</div>
              </div>
              <div className="cp-card-stat cp-health-stat" title={hubHealthData.title} onClick={e => e.stopPropagation()}>
                <div className="cp-card-stat-val" style={{ color: hubHealthData.color }}>{hubHealthData.score}%</div>
                <div className="cp-card-stat-lbl">{hubHealthData.label}</div>
                <HealthTooltip breakdown={hubHealthData.breakdown} />
              </div>
            </div>
          </div>
          )}

          {/* Remote cluster cards */}
          {remoteAgents.map((agent) => {
            const clusterName = agent.clusterName || agent.name || "unknown";
            const pInfo = getPlatformInfo(agent.platform);
            const st = statusDisplay(agent.status);
            const summary = agent.summary || {};
            const parsedNodes = parseNodeStr(summary.nodes);
            const remoteHealthData = computeHealthScore({
              nodes: parsedNodes,
              operators: summary.operators,
              pods: typeof summary.pods === "object" ? summary.pods : { running: summary.pods || 0, total: summary.pods || 0 },
            });

            const staleClass = (agent.status === "stale") ? " cp-card-stale" : (agent.status === "unreachable" || agent.status === "error") ? " cp-card-unreachable" : "";

            return (
              <div className={"cp-card" + staleClass} key={clusterName} onClick={() => onSelectCluster(clusterName)}>
                <div className="cp-card-header">
                  <HealthRing score={remoteHealthData.score} icon={pInfo.icon} color={pInfo.color} />
                  <div className="cp-card-info">
                    <div className="cp-card-name" title={labels[clusterName] ? `${labels[clusterName]} (${clusterName})` : clusterName}>{labels[clusterName] || clusterName}</div>
                    <div className="cp-card-platform">{pInfo.name}<ConnBadge type={summary.connectionType || "spoke"} /></div>
                  </div>
                  <KebabMenu items={[
                    { icon: "📊", label: "Status Check", action: async () => {
                      setActionResult({ title: "Status Check", cluster: clusterName, loading: true });
                      const r = await clusterAction(`/api/agent/${encodeURIComponent(clusterName)}/status`, "GET");
                      setActionResult(prev => ({ ...prev, loading: false, data: r.ok ? r.data : null, error: r.ok ? null : (r.data?.error || r.error || "Failed") }));
                    }},
                    { icon: "🔍", label: "Verify Health", action: async () => {
                      setActionResult({ title: "Verify Health", cluster: clusterName, loading: true });
                      const r = await clusterAction(`/api/agent/${encodeURIComponent(clusterName)}/health-check`, "POST");
                      setActionResult(prev => ({ ...prev, loading: false, data: r.ok ? r.data : null, error: r.ok ? null : (r.data?.error || r.error || "Failed") }));
                    }},
                    { icon: "🚀", label: "Redeploy", action: async () => {
                      if (!window.confirm(`Trigger a rollout restart on ${clusterName}?\n\nThis will restart the agent pod on the remote cluster.`)) return;
                      setActionResult({ title: "Redeploy", cluster: clusterName, loading: true });
                      const r = await clusterAction(`/api/agent/${encodeURIComponent(clusterName)}/redeploy`, "POST");
                      setActionResult(prev => ({ ...prev, loading: false, data: r.ok ? r.data : null, error: r.ok ? null : (r.data?.error || r.error || "Failed") }));
                      if (r.ok) refetchAgents();
                    }},
                    { icon: "✏️", label: "Edit Cluster", action: () => { setEditCluster({ name: clusterName, platform: agent.platform, apiUrl: agent.apiUrl || "" }); setConnectOpen(true); } },
                    { icon: "🏷", label: "Rename (display name)", action: () => renameCluster(clusterName) },
                    { icon: "↻", label: "Reconnect", action: async () => {
                      setActionResult({ title: "Reconnect", cluster: clusterName, loading: true });
                      const r = await clusterAction(`/api/agent/${encodeURIComponent(clusterName)}/reconnect`, "POST");
                      setActionResult(prev => ({ ...prev, loading: false, data: r.ok ? r.data : null, error: r.ok ? null : (r.data?.error || r.error || "Failed") }));
                      if (r.ok) setTimeout(refetchAgents, 3000);
                    }},
                    { sep: true },
                    { icon: "🗑", label: "Remove Cluster", danger: true, action: () => setConfirmDelete(clusterName) },
                  ]} />
                </div>
                <div className="cp-card-status">
                  <span className="cp-card-status-dot" style={{
                    background: st.color,
                    animation: st.pulse ? "pulse 2s infinite" : "none"
                  }} />
                  <span className="cp-card-status-label" style={{ color: st.color }}>{st.label}</span>
                  {agent.outdated && (
                    <span className="cp-card-outdated-badge" title={`Running ${agent.mcpVersion || "unknown"} — hub is ${hubMcpVersion || "unknown"}`}>Update Available</span>
                  )}
                  {agent.lastHeartbeat && (agent.status === "stale" || agent.status === "unreachable") && (
                    <span className="cp-card-last-seen">Last seen: {new Date(agent.lastHeartbeat).toLocaleString()}</span>
                  )}
                </div>
                <HardwareRow compute={summary.compute} />
                <div className="cp-card-stats">
                  <div className="cp-card-stat">
                    <div className="cp-card-stat-val">{summary.version || agent.version || "--"}</div>
                    <div className="cp-card-stat-lbl">Version</div>
                  </div>
                  <div className="cp-card-stat">
                    <div className="cp-card-stat-val">{summary.nodes || "--"}</div>
                    <div className="cp-card-stat-lbl">Nodes</div>
                  </div>
                  <div className="cp-card-stat cp-health-stat" title={remoteHealthData.title} onClick={e => e.stopPropagation()}>
                    <div className="cp-card-stat-val" style={{ color: remoteHealthData.color }}>{remoteHealthData.score}%</div>
                    <div className="cp-card-stat-lbl">{remoteHealthData.label}</div>
                    <HealthTooltip breakdown={remoteHealthData.breakdown} />
                  </div>
                </div>
              </div>
            );
          })}

          {/* Add Cluster card */}
          <div className="cp-card-add" onClick={() => { setEditCluster(null); setConnectOpen(true); }}>
            <div className="cp-card-add-icon">+</div>
            <div className="cp-card-add-label">Connect a Cluster</div>
            <div className="cp-card-add-platforms">
              {Object.values(PLATFORM_MAP).map((p) => (
                <span key={p.name} className="cp-platform-pill" style={{ color: p.color, borderColor: p.color }}>
                  {p.icon} {p.name}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Fleet AI bar */}
        <FleetAIBar />
      </div>

      {/* Connect Cluster Modal */}
      {connectOpen && (
        <ModalErrorBoundary onClose={() => { setConnectOpen(false); setEditCluster(null); }}>
          <ConnectClusterModal open={connectOpen} onClose={() => { setConnectOpen(false); setEditCluster(null); }} onConnected={handleConnected} editCluster={editCluster} />
        </ModalErrorBoundary>
      )}

      {/* Delete Confirmation Dialog */}
      {confirmDelete && (
        <div className="cp-confirm-overlay" onClick={() => setConfirmDelete(null)}>
          <div className="cp-confirm-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="cp-confirm-icon">
              <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="#ef4444" strokeWidth="1.5">
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="13" /><circle cx="12" cy="16" r="0.5" fill="#ef4444" />
              </svg>
            </div>
            <div className="cp-confirm-title">Remove Cluster</div>
            <div className="cp-confirm-msg">
              Are you sure you want to remove <strong>{confirmDelete}</strong> from the fleet?
              This will unregister the cluster from the hub. The spoke deployment on the remote cluster will not be deleted.
            </div>
            <div className="cp-confirm-actions">
              <button className="cp-confirm-cancel" onClick={() => setConfirmDelete(null)}>Cancel</button>
              <button className="cp-confirm-delete" onClick={async () => {
                const name = confirmDelete;
                setConfirmDelete(null);
                try {
                  const resp = await fetch(`/api/agent/${encodeURIComponent(name)}`, { method: "DELETE" });
                  const data = await resp.json().catch(() => ({}));
                  showToast(data.message || `Cluster "${name}" removed from fleet`, resp.ok ? "ok" : "err");
                } catch (err) {
                  showToast("Error removing cluster: " + err.message, "err");
                }
                refetchAgents();
              }}>Remove Cluster</button>
            </div>
          </div>
        </div>
      )}

      {/* Action Result Modal */}
      {actionResult && createPortal(
        <div className="ccm-overlay" onClick={() => setActionResult(null)}>
          <div className="ccm" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="ccm-header">
              <div className="ccm-header-left">
                <h2>{actionResult.title} — {actionResult.cluster}</h2>
              </div>
              <button className="ccm-close" onClick={() => setActionResult(null)}>x</button>
            </div>
            <div className="ccm-body" style={{ padding: 20 }}>
              {actionResult.loading && (
                <div style={{ textAlign: "center", padding: 30 }}>
                  <div style={{ fontSize: 28, marginBottom: 12, animation: "pulse 1.5s infinite" }}>...</div>
                  <div style={{ color: "var(--text2)", fontSize: 13 }}>Running {actionResult.title.toLowerCase()} on {actionResult.cluster}...</div>
                </div>
              )}
              {actionResult.error && (
                <div style={{ background: "color-mix(in srgb, var(--crit) 10%, transparent)", border: "1px solid var(--crit)", borderRadius: 8, padding: 14, marginBottom: 12 }}>
                  <div style={{ fontWeight: 600, color: "var(--crit)", marginBottom: 4 }}>Error</div>
                  <div style={{ fontSize: 13, color: "var(--text)" }}>{actionResult.error}</div>
                </div>
              )}
              {actionResult.data && !actionResult.loading && (
                <ActionResultContent title={actionResult.title} data={actionResult.data} />
              )}
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

function ActionResultContent({ title, data }) {
  const kvRow = (label, value, color) => (
    <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid var(--border)", fontSize: 13 }}>
      <span style={{ color: "var(--text2)", fontWeight: 500 }}>{label}</span>
      <span style={{ color: color || "var(--text)", fontWeight: 600 }}>{value ?? "—"}</span>
    </div>
  );

  // Status Check (remote) — /api/agent/{name}/status
  if (title === "Status Check" && (data.clusterName || data.summary)) {
    const s = data.summary || data;
    const statusColor = data.status === "live" ? "var(--ok)" : data.status === "stale" ? "var(--warn)" : "var(--crit)";
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {kvRow("Cluster", data.clusterName || data.cluster || "—")}
        {kvRow("Status", (data.status || "unknown").toUpperCase(), statusColor)}
        {kvRow("Platform", data.platform || s.platform || "—")}
        {kvRow("Version", s.version || data.version || "—")}
        {kvRow("Health", s.health || data.health || "—", s.health === "healthy" ? "var(--ok)" : s.health === "degraded" ? "var(--crit)" : "var(--warn)")}
        {kvRow("Nodes", s.nodes || "—")}
        {kvRow("Pods", s.pods ?? s.totalPods ?? "—")}
        {kvRow("Issues", s.issues ?? "0", (s.issues || 0) > 0 ? "var(--crit)" : "var(--ok)")}
        {kvRow("Warnings", s.warnings ?? "0", (s.warnings || 0) > 0 ? "var(--warn)" : "var(--ok)")}
        {data.agentVersion && kvRow("Agent Version", data.agentVersion)}
        {data.mcpVersion && kvRow("MCP Version", data.mcpVersion)}
        {kvRow("Bridge Connected", data.bridgeConnected ? "Yes" : "No", data.bridgeConnected ? "var(--ok)" : "var(--warn)")}
        {kvRow("Actions Enabled", data.actionsEnabled ? "Yes" : "No")}
        {data.lastReportTime && kvRow("Last Report", new Date(data.lastReportTime).toLocaleString())}
        {data.lastReportAgeSec != null && kvRow("Report Age", data.lastReportAgeSec < 60 ? `${data.lastReportAgeSec}s ago` : `${Math.round(data.lastReportAgeSec / 60)}m ago`)}
        {data.outdated && (
          <div style={{ marginTop: 8, padding: "8px 12px", borderRadius: 8, background: "color-mix(in srgb, var(--warn) 10%, transparent)", border: "1px solid var(--warn)", fontSize: 12, color: "var(--warn)" }}>
            Agent is outdated (running {data.mcpVersion}, hub is {data.hubVersion}). Consider redeploying.
          </div>
        )}
      </div>
    );
  }

  // Status Check (hub) — /api/cluster/summary
  if (title === "Status Check" && (data.isOpenShift !== undefined || data.cluster)) {
    const c = data.cluster || {};
    const n = data.nodes || {};
    const o = data.operators || {};
    const health = c.health || data.health || "unknown";
    const healthColor = health === "healthy" ? "var(--ok)" : health === "degraded" ? "var(--crit)" : "var(--warn)";
    const nsCount = typeof data.namespaces === "object" ? data.namespaces.total : data.namespaces;
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {kvRow("Platform", data.isOpenShift ? "OpenShift" : "Kubernetes")}
        {kvRow("Version", c.version || c.kubernetesVersion || "—")}
        {kvRow("Health", health.toUpperCase(), healthColor)}
        {kvRow("Nodes", `${n.ready || 0} / ${n.total || 0} ready`)}
        {nsCount != null && kvRow("Namespaces", nsCount)}
        {o.total != null && kvRow("Operators", `${o.healthy || 0} / ${o.total || 0} healthy`)}
        {o.degraded != null && o.degraded > 0 && kvRow("Degraded Operators", o.degraded, "var(--crit)")}
        {data.pods != null && kvRow("Pods", typeof data.pods === "object" ? `${data.pods.running || 0} running / ${data.pods.total || 0} total` : data.pods)}
      </div>
    );
  }

  // Verify Health — /api/cluster/health-check or /api/agent/{name}/health-check
  if (title === "Verify Health") {
    const checks = data.checks || data.result || {};
    const isOk = data.ok !== false;
    const healthColor = data.health === "healthy" ? "var(--ok)" : data.health === "degraded" ? "var(--crit)" : data.health === "warning" ? "var(--warn)" : "var(--text2)";
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {kvRow("Result", isOk ? "HEALTHY" : "ISSUES FOUND", isOk ? "var(--ok)" : "var(--crit)")}
        {data.health && kvRow("Overall Health", data.health.toUpperCase(), healthColor)}
        {data.target && kvRow("Target", data.target)}
        {data.via && kvRow("Source", data.via === "direct-api" ? "Direct API" : data.via === "cached-report" ? "Cached Report" : data.via)}
        {checks.nodes && kvRow("Nodes", `${checks.nodes.ready || 0} / ${checks.nodes.total || 0} ready`, checks.nodes.ready === checks.nodes.total ? "var(--ok)" : "var(--warn)")}
        {checks.operators && kvRow("Operators", `${checks.operators.healthy || 0} / ${checks.operators.total || 0} healthy`, checks.operators.degraded > 0 ? "var(--crit)" : "var(--ok)")}
        {checks.operators?.degraded > 0 && (
          <div style={{ padding: "6px 0", borderBottom: "1px solid var(--border)", fontSize: 12 }}>
            <span style={{ color: "var(--text2)" }}>Degraded: </span>
            {(checks.operators.degradedNames || []).map((n, i) => (
              <span key={i} style={{ display: "inline-block", background: "color-mix(in srgb, var(--crit) 12%, transparent)", color: "var(--crit)", padding: "1px 8px", borderRadius: 8, fontSize: 11, fontWeight: 600, marginRight: 4, marginBottom: 2 }}>
                {n}
              </span>
            ))}
          </div>
        )}
        {checks.pods && kvRow("Pods", typeof checks.pods === "object" ? `${checks.pods.running || checks.pods.total || 0} total` : checks.pods)}
        {checks.apiServer && kvRow("API Server", checks.apiServer.reachable ? "Reachable" : "Unreachable", checks.apiServer.reachable ? "var(--ok)" : "var(--crit)")}
        {checks.cachedAt && kvRow("Data From", new Date(checks.cachedAt).toLocaleString())}
        {data.proxiedTo && kvRow("Proxied To", data.proxiedTo)}
        {data.message && (
          <div style={{ marginTop: 6, padding: "8px 12px", borderRadius: 8, background: isOk ? "color-mix(in srgb, var(--ok) 8%, transparent)" : "color-mix(in srgb, var(--crit) 8%, transparent)", border: `1px solid ${isOk ? "var(--ok)" : "var(--crit)"}`, fontSize: 12, color: isOk ? "var(--ok)" : "var(--text)" }}>
            {data.message}
          </div>
        )}
      </div>
    );
  }

  // Redeploy / Reconnect / Sync RBAC — generic action result
  const isOk = data.ok !== false;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 0" }}>
        <span style={{ fontSize: 24 }}>{isOk ? "✅" : "❌"}</span>
        <div>
          <div style={{ fontWeight: 700, fontSize: 15, color: isOk ? "var(--ok)" : "var(--crit)" }}>
            {isOk ? "Success" : "Failed"}
          </div>
          <div style={{ fontSize: 13, color: "var(--text2)", marginTop: 2 }}>
            {data.message || (isOk ? `${title} completed successfully` : `${title} failed`)}
          </div>
        </div>
      </div>
      {data.target && kvRow("Target", data.target)}
      {data.via && kvRow("Via", data.via === "direct-api" ? "Direct API" : data.via)}
      {data.namespace && kvRow("Namespace", data.namespace)}
      {data.proxiedTo && kvRow("Proxied To", data.proxiedTo)}
      {data.guidance && (
        <div style={{ marginTop: 8, padding: "10px 12px", borderRadius: 8, background: "var(--bg2)", border: "1px solid var(--border)", fontSize: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 6, color: "var(--text)" }}>Troubleshooting Steps:</div>
          {data.guidance.map((g, i) => (
            <div key={i} style={{ color: "var(--text2)", marginBottom: 3, fontFamily: "'SF Mono', 'Fira Code', monospace", fontSize: 11 }}>{g}</div>
          ))}
        </div>
      )}
    </div>
  );
}

function FleetAIBar() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [response, setResponse] = useState("");
  const [loading, setLoading] = useState(false);

  const ask = async (q) => {
    const text = q || query;
    if (!text.trim()) return;
    setLoading(true);
    setResponse("");
    try {
      const res = await fetch("/api/fleet/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      const data = await res.json();
      setResponse(data.reply || data.error || "No response from fleet.");
    } catch (err) {
      setResponse("Error: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const QUICK = [
    { label: "Health overview", q: "fleet health overview" },
    { label: "Upgrades", q: "which clusters have upgrades available?" },
    { label: "Problem pods", q: "problem pods across all clusters" },
    { label: "Security posture", q: "security posture across the fleet" },
    { label: "Capacity", q: "fleet inventory and capacity" },
  ];

  return (
    <div className={"cp-fleet-bar" + (open ? " open" : "")}>
      <div className="cp-fleet-bar-inner">
        <div className="cp-fleet-bar-header" onClick={() => setOpen(!open)}>
          <div className="cp-fleet-bar-title">
            <span>{"\u{1F30D}"}</span>
            <span className="cp-fleet-label">Fleet AI</span>
            <span className="cp-fleet-badge">ALL CLUSTERS</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span className="cp-fleet-bar-hint">Ask across every connected cluster</span>
            <span className="cp-fleet-bar-chevron">{"▼"}</span>
          </div>
        </div>
        {open && (
          <div className="cp-fleet-bar-body" style={{ display: "block" }}>
            <div className="cp-fleet-input-row">
              <input
                type="text"
                className="cp-fleet-input"
                placeholder="e.g. which clusters have upgrades available?"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && ask()}
              />
              <button className="cp-fleet-btn" onClick={() => ask()} disabled={loading}>
                {loading ? "Thinking…" : "Ask Fleet"}
              </button>
            </div>
            <div className="cp-fleet-chips">
              {QUICK.map((c) => (
                <button key={c.label} className="fleet-chip" onClick={() => { setQuery(c.q); ask(c.q); }}>
                  {c.label}
                </button>
              ))}
            </div>
            {response && (
              <div
                className="cp-fleet-response md-content"
                style={{ display: "block", marginTop: 12 }}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(response) }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
