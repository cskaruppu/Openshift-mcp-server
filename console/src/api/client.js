/**
 * Cluster-aware API client.
 *
 * Mirrors the backend contract used by the legacy dashboard:
 *   - Appends `?cluster=<id>` for any non-local cluster.
 *   - Sends the `X-Cluster-Context` header so the backend can cross-check it
 *     against the query param (defense-in-depth against context spoofing).
 *
 * The `signal` is supplied by TanStack Query, which aborts it automatically
 * when the query key changes (i.e. on cluster switch) — so requests for the
 * previous cluster are cancelled the moment the user switches.
 */

const API_BASE = ""; // same-origin; backend serves the app

export function clusterUrl(path, cluster) {
  const url = API_BASE + path;
  if (!cluster || cluster === "local") return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}cluster=${encodeURIComponent(cluster)}`;
}

export async function apiGet(path, { cluster, signal } = {}) {
  const res = await fetch(clusterUrl(path, cluster), {
    signal,
    credentials: "same-origin",
    headers: {
      "X-Cluster-Context": cluster || "local",
      Accept: "application/json",
    },
  });
  if (res.status === 401) {
    recheckAuth();
    const err = new Error("Authentication required");
    err.code = 401;
    throw err;
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(readableError(res.status, res.statusText, body));
  }
  return res.json();
}

/**
 * A short, readable error. An HTML page (the OpenShift router's
 * "Application is not available", a proxy error page) becomes a sentence
 * instead of raw markup; a JSON body gives its "error" field.
 */
export function readableError(status, statusText, body = "") {
  const b = String(body || "").trim();
  if (b.startsWith("<")) {
    if (status === 503 || /Application is not available/i.test(b)) return `${status} The cluster's agent is not answering (its route has no running pod behind it). Check the agent pod on that cluster.`;
    if (status === 502 || status === 504) return `${status} The cluster's agent did not respond in time.`;
    return `${status} ${statusText || "Request failed"}`;
  }
  try { const j = JSON.parse(b); if (j && (j.error || j.message)) return `${status} ${j.error || j.message}`; } catch { /* not JSON */ }
  return `${status} ${statusText}${b ? ": " + b.slice(0, 200) : ""}`;
}

let _recheckPending = false;
async function recheckAuth() {
  if (_recheckPending) return;
  _recheckPending = true;
  try {
    const { useAuthStore } = await import("../store/authStore");
    const res = await fetch("/api/auth/status");
    const data = await res.json();
    if (data.authenticated) {
      useAuthStore.getState().setAuth(data.user);
    } else if (data.mode === "none") {
      useAuthStore.getState().setAuth({ name: "anonymous", role: "admin" });
    } else {
      useAuthStore.getState().setUnauthenticated(data.mode);
    }
  } catch { /* ignore */ }
  finally { _recheckPending = false; }
}
