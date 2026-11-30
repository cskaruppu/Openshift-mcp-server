/**
 * Scope part of the AI Chat cache keys.
 *
 * A cached reply may only be served to someone who would have been given the
 * same reply: same role, same namespace restrictions, same sign-in kind. Without
 * this a viewer limited to one namespace could receive the answer cached for an
 * admin who asked the same question a moment earlier.
 */
import { createHash } from "node:crypto";

export function chatCacheScope(user, { getRole, getNamespaces } = {}) {
  if (!user) return "anon";
  const name = String(user.name || user.username || "");
  const role = String(user.role || (getRole ? getRole(name) : "") || "viewer");
  const kind = user.method === "token" ? "token" : "user";
  let ns = [];
  try { ns = (getNamespaces ? getNamespaces(name) : user.namespaces) || []; } catch { ns = []; }
  const nsPart = !Array.isArray(ns) || ns.length === 0 || ns.includes("*")
    ? "all"
    : [...new Set(ns.map(String))].sort().join(",");
  // Admins see everything, so they can share one bucket per sign-in kind.
  if (role === "admin" && nsPart === "all") return `${kind}-admin`;
  return createHash("sha256").update(`${kind}|${role}|${nsPart}`).digest("hex").slice(0, 16);
}
