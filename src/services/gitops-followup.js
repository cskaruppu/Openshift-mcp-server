/**
 * GitOps follow-up after an incident fix: when the workload is managed by
 * Argo CD, the cluster change will be undone on the next sync unless the same
 * change goes into Git. This works out that change and, when a GitHub/GitLab
 * token is configured (GITHUB_TOKEN / GITLAB_TOKEN), opens a pull request on
 * the Application's repository. Otherwise it returns the suggested change for
 * a person to make.
 */

/** The Argo CD Application that manages an object, from its tracking annotation/label. */
export function argoAppOf(obj) {
  const a = obj?.metadata?.annotations || {}, l = obj?.metadata?.labels || {};
  const tid = a["argocd.argoproj.io/tracking-id"];
  if (tid) return { name: tid.split(":")[0], via: "tracking-id" };
  if (l["app.kubernetes.io/instance"] && (a["argocd.argoproj.io/sync-wave"] || a["kubectl.kubernetes.io/last-applied-configuration"]?.includes("argocd"))) return { name: l["app.kubernetes.io/instance"], via: "instance label" };
  return null;
}

const q = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Edit one manifest file's text for the fix. Returns the new text, or null when
 * the file does not hold the target. Text edits keep comments and layout.
 */
export function patchManifest(text, remediation, { target, before = {}, after = {} } = {}) {
  const t = String(text || "");
  if (!new RegExp(`name:\\s*["']?${q(target)}["']?\\s*$`, "m").test(t) && remediation.action !== "rollout_undo") return null;
  if (remediation.action === "increase_memory" && remediation.beforeMemory && remediation.afterMemory) {
    const re = new RegExp(`(memory:\\s*["']?)${q(remediation.beforeMemory)}(["']?)`);
    return re.test(t) ? t.replace(re, `$1${remediation.afterMemory}$2`) : null;
  }
  if (remediation.action === "rightsize") return patchRequests(t, target, remediation);
  if (remediation.action === "expand_pvc" && remediation.beforeStorage && remediation.afterStorage) {
    const re = new RegExp(`(storage:\\s*["']?)${q(remediation.beforeStorage)}(["']?)`);
    return re.test(t) ? t.replace(re, `$1${remediation.afterStorage}$2`) : null;
  }
  if (remediation.action === "rollout_undo" && before.image && after.image && before.image !== after.image) {
    const [badRepo, badTag] = splitImage(before.image), [goodRepo, goodTag] = splitImage(after.image);
    if (t.includes(before.image)) return t.split(before.image).join(after.image);
    // kustomize images: newTag
    if (badRepo === goodRepo && badTag && goodTag && new RegExp(`name:\\s*${q(badRepo)}`).test(t) && new RegExp(`newTag:\\s*["']?${q(badTag)}`).test(t)) {
      return t.replace(new RegExp(`(newTag:\\s*["']?)${q(badTag)}`), `$1${goodTag}`);
    }
    return null;
  }
  return null;
}
/**
 * Right-size: set resources.requests (cpu, memory) of the target's container in a
 * manifest. Keeps layout; only edits the first "requests:" block after the target
 * (and after the named container when given). Limits are not changed.
 */
export function patchRequests(text, target, { container = null, cpuReq = null, memReq = null } = {}) {
  const lines = String(text).split("\n");
  let i = lines.findIndex((l) => new RegExp(`name:\\s*["']?${q(target)}["']?\\s*$`).test(l));
  if (i < 0) return null;
  if (container) { const c = lines.findIndex((l, k) => k > i && new RegExp(`-\\s*name:\\s*["']?${q(container)}["']?\\s*$`).test(l)); if (c > 0) i = c; }
  const r = lines.findIndex((l, k) => k > i && /^\s*requests:\s*$/.test(l));
  if (r < 0) return null;
  const ind = lines[r].match(/^\s*/)[0].length;
  let changed = false;
  for (let k = r + 1; k < lines.length; k++) {
    const m = lines[k].match(/^(\s*)(cpu|memory):(\s*)(["']?)([^"'\s#]+)(["']?)(.*)$/);
    if (!m) { if (lines[k].trim() && lines[k].match(/^\s*/)[0].length <= ind) break; continue; }
    if (m[1].length <= ind) break;
    const v = m[2] === "cpu" ? cpuReq : memReq;
    if (v && v !== m[5]) { lines[k] = `${m[1]}${m[2]}:${m[3]}${m[4]}${v}${m[6]}${m[7]}`; changed = true; }
  }
  return changed ? lines.join("\n") : null;
}
function splitImage(img) { const s = String(img).split("@")[0]; const i = s.lastIndexOf(":"); return i > s.lastIndexOf("/") ? [s.slice(0, i), s.slice(i + 1)] : [s, null]; }

/** What a person would change, in words, when no pull request can be opened. */
export function suggestedChange(remediation, { target, before = {}, after = {} }) {
  if (remediation.action === "increase_memory") return `Set the memory limit of ${remediation.container || "the container"} in ${target} to ${remediation.afterMemory} (was ${remediation.beforeMemory}).`;
  if (remediation.action === "expand_pvc") return `Set the storage request of PVC ${target} to ${remediation.afterStorage}.`;
  if (remediation.action === "rightsize") return `Set the requests of ${remediation.container || "the container"} in ${target} to ${[remediation.cpuReq && `CPU ${remediation.cpuReq}`, remediation.memReq && `memory ${remediation.memReq}`].filter(Boolean).join(", ")} (measured use plus headroom; limits unchanged).`;
  if (remediation.action === "rollout_undo") return `Pin ${target} to ${after.image || "the previous image"} instead of ${before.image || "the failing image"}, and fix the new version before rolling it out again.`;
  return null;
}

/**
 * Run the follow-up for a resolved session. deps: { get(path), git: git-providers module, now }
 * → { managed, app?, repo?, path?, pr?: { number, url }, suggested, error? } | null when not GitOps-managed.
 */
export async function followUp(session, deps) {
  const rem = session.remediation;
  if (!rem || rem.action === "rollout_restart") return null; // a restart changes nothing in Git
  const ns = session.namespace, name = session.target;
  let obj;
  try {
    obj = rem.action === "expand_pvc"
      ? await deps.get(`/api/v1/namespaces/${ns}/persistentvolumeclaims/${encodeURIComponent(name)}`)
      : await deps.get(`/apis/apps/v1/namespaces/${ns}/${rem.workloadKind || "deployment"}s/${encodeURIComponent(name)}`);
  } catch { return null; }
  const app = argoAppOf(obj);
  if (!app) return null;
  const before = { image: session.specBefore?.image || null }, after = { image: (obj?.spec?.template?.spec?.containers || [])[0]?.image || null };
  const out = { managed: true, tool: "Argo CD", app: app.name, suggested: suggestedChange(rem, { target: name, before, after }), note: "Argo CD would re-apply the old value on its next sync unless Git is changed too." };
  let appObj = null;
  try {
    const apps = (await deps.get("/apis/argoproj.io/v1alpha1/applications"))?.items || [];
    appObj = apps.find((a) => a.metadata?.name === app.name) || null;
  } catch { /* no access to Applications */ }
  const src = appObj?.spec?.source || appObj?.spec?.sources?.[0];
  if (!src?.repoURL) return { ...out, error: "Application source not readable" };
  out.repo = src.repoURL; out.path = src.path || ""; out.revision = src.targetRevision || null;
  const repo = deps.git.parseRepoUrl(src.repoURL);
  if (!repo?.configured) return { ...out, error: repo ? `${repo.provider === "github" ? "GITHUB_TOKEN" : "GITLAB_TOKEN"} not set — change it by hand` : "Repository host not recognised" };
  try {
    const base = (src.targetRevision && !/^HEAD$/i.test(src.targetRevision)) ? src.targetRevision : await deps.git.defaultBranch(repo);
    const files = (await deps.git.listFiles(repo, base, src.path || "")).filter((f) => /\.ya?ml$/i.test(f)).slice(0, 200);
    for (const f of files) {
      const file = await deps.git.getFile(repo, base, f);
      if (!file) continue;
      const next = patchManifest(file.content, rem, { target: name, before, after });
      if (next && next !== file.content) {
        const pr = await deps.git.openChange(repo, {
          base, branch: `auto-remediation/${session.id}`,
          title: rem.action === "rightsize" ? `Right-size ${name}: requests from measured use` : `Keep incident fix for ${name}: ${rem.action.replace(/_/g, " ")} (${session.incidentNumber || session.id})`,
          body: rem.action === "rightsize" ? `TCS Agentic AI suggests right-sizing ${name} from 7 days of measured use.\n\n${out.suggested}\n\n${rem.saving ? `Estimated saving: ${rem.saving}\n\n` : ""}Review and merge to apply; Argo CD rolls it out.` : `TCS Agentic AI applied this fix on the cluster for ${session.title} and verified it.\n\n${out.suggested}\n\nWithout this change Argo CD would undo the fix on its next sync.\n\nIncident: ${session.incidentNumber || session.id}`,
          files: [{ path: f, content: next, sha: file.sha }], labels: [rem.action === "rightsize" ? "right-sizing" : "auto-remediation"],
        });
        return { ...out, pr: { number: pr.number, url: pr.url }, file: f };
      }
    }
    return { ...out, error: "No manifest in the Application path holds the value to change" };
  } catch (e) { return { ...out, error: e.message }; }
}
