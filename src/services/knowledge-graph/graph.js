/**
 * Fleet knowledge graph: the in-memory graph.
 *
 * Things (nodes) have a kind and a name; links (edges) have a relation. Ids are
 * stable strings ("Pod:payments/api-0"), so the same thing read twice is one
 * node. This is a read-only COPY of what the cluster says: it is rebuilt from
 * the cluster, never edited by hand, and never the source of truth.
 */

export const id = (kind, name, ns = "") => `${kind}:${ns ? `${ns}/` : ""}${name}`;

export class Graph {
  constructor(meta = {}) {
    this.meta = { ...meta };
    this.nodes = new Map();
    this.edges = [];
    this._out = new Map();
    this._in = new Map();
    this._seen = new Set();
  }

  add(kind, name, { ns = "", ...props } = {}) {
    const key = id(kind, name, ns);
    const cur = this.nodes.get(key);
    if (cur) Object.assign(cur.props, props);
    else this.nodes.set(key, { id: key, kind, name, ns, props });
    return key;
  }

  link(from, rel, to, props = {}) {
    if (!from || !to || !this.nodes.has(from) || !this.nodes.has(to)) return;
    const k = `${from}|${rel}|${to}`;
    if (this._seen.has(k)) return;
    this._seen.add(k);
    const e = { from, rel, to, props };
    this.edges.push(e);
    if (!this._out.has(from)) this._out.set(from, []);
    if (!this._in.has(to)) this._in.set(to, []);
    this._out.get(from).push(e);
    this._in.get(to).push(e);
  }

  get(key) { return this.nodes.get(key) || null; }
  out(key, rel) { return (this._out.get(key) || []).filter((e) => !rel || e.rel === rel); }
  in(key, rel) { return (this._in.get(key) || []).filter((e) => !rel || e.rel === rel); }
  ofKind(kind) { return [...this.nodes.values()].filter((n) => n.kind === kind); }

  stats() {
    const kinds = {};
    for (const n of this.nodes.values()) kinds[n.kind] = (kinds[n.kind] || 0) + 1;
    const rels = {};
    for (const e of this.edges) rels[e.rel] = (rels[e.rel] || 0) + 1;
    return { things: this.nodes.size, links: this.edges.length, kinds, rels };
  }

  toJSON() {
    return { meta: this.meta, nodes: [...this.nodes.values()], edges: this.edges.map(({ from, rel, to, props }) => ({ from, rel, to, ...(Object.keys(props || {}).length ? { props } : {}) })) };
  }

  static fromJSON(j = {}) {
    const g = new Graph(j.meta || {});
    for (const n of j.nodes || []) g.nodes.set(n.id, { id: n.id, kind: n.kind, name: n.name, ns: n.ns || "", props: n.props || {} });
    for (const e of j.edges || []) g.link(e.from, e.rel, e.to, e.props || {});
    return g;
  }
}

/** What changed between two copies of a cluster's graph (for "what changed since it worked"). */
export function diff(before, after) {
  const a = before instanceof Graph ? before : Graph.fromJSON(before);
  const b = after instanceof Graph ? after : Graph.fromJSON(after);
  const added = [], removed = [], changed = [];
  for (const [k, n] of b.nodes) {
    const o = a.nodes.get(k);
    if (!o) added.push(n);
    else if (JSON.stringify(o.props) !== JSON.stringify(n.props)) changed.push({ id: k, kind: n.kind, name: n.name, ns: n.ns, before: o.props, after: n.props });
  }
  for (const [k, n] of a.nodes) if (!b.nodes.has(k)) removed.push(n);
  const ek = (e) => `${e.from}|${e.rel}|${e.to}`;
  const ae = new Set(a.edges.map(ek)), be = new Set(b.edges.map(ek));
  return {
    added, removed, changed,
    linksAdded: b.edges.filter((e) => !ae.has(ek(e))).map(({ from, rel, to }) => ({ from, rel, to })),
    linksRemoved: a.edges.filter((e) => !be.has(ek(e))).map(({ from, rel, to }) => ({ from, rel, to })),
  };
}
