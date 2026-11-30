# TCS Agentic AI — Design Contract

## Product structure (approved)

One platform, **TCS Agentic AI for Hybrid Infrastructure**, with two products:

- **Agentic Operations** (AIOps for hybrid infrastructure): the cluster picker, then the
  4 tabs below; Automation Hub agents including Ops Twin and User & Access.
- **Private AI Factory** (AI infrastructure on your GPUs): its own page and header
  (`CommandCenter` with `embedded`).

After login a **launcher** (`components/products/Products.jsx`) lets people choose; a
**back arrow** returns to it (from the cluster list and from Private AI Factory); a
remembered default skips the launcher. Headers keep the original glass style and the title
"TCS Agentic AI for Hybrid Infrastructure", with the product as a small second line. Administration (clusters, integrations, MCP endpoint, licences) is shared.
Products can be hidden per installation with `PRODUCT_AGENTIC_OPS=false` /
`PRODUCT_PRIVATE_AI=false` (`/api/products`).

## PROTECTED — Do NOT Modify These

1. **App.jsx** — Header with 4 tabs (Dashboard, AI Chat, Audit, AI Intelligence), back pill, title with product line, actions; the launcher / product routing
2. **ClusterPickerView.jsx** — Workspace selection screen with cluster cards, kebab menus, platform detection
3. **LoginOverlay.jsx** — Auth gate with password + token tabs, TCS branding
4. **styles.css** — All existing CSS classes (.app-header, .nav-tab, .brand, .login-*, .dash-*, .cp-*, .ac-*, .aud-*, .intel-*)
5. **NAV array in App.jsx** — Exactly 4 items: Dashboard, AI Chat, Audit, AI Intelligence. No additions without explicit approval.

## Existing Views — Do NOT Restructure

| Tab | View | Widgets/Features |
|---|---|---|
| Dashboard | DashboardView.jsx | 16 widgets (health, nodes, pods, ns, operators, alerts, risk, scores, vulns, changes, capacity, optimization, timeline, topology, heatmap, emergency) |
| AI Chat | ChatView.jsx + ChatTokens.jsx | Sidebar, conversation, fix proposals, ServiceNow, upgrade cards |
| Audit | AuditView.jsx | Compliance trail, CIS scoring, change requests |
| AI Intelligence | IntelligenceView.jsx | Risk predictions, anomaly detection, knowledge base, incident correlation |

## Design System (Available for Future Use)

Shared components in `src/design/` — ready to import when needed:
- `tokens.js` — Colors, fonts, spacing, radius (single source of truth)
- `StatusDot` — Health indicators
- `SeverityBadge` — SEV-1/2/3 badges
- `ExpandableSection` — Progressive disclosure
- `ConfirmDialog` — Destructive action confirmation
- `ActionCard` — Fix proposal cards
- `ProgressTimeline` — Step-by-step progress

Import: `import { StatusDot, SeverityBadge } from '../design'`

## Typography

- UI: Inter (400, 500, 600, 700, 800)
- Code: SF Mono / Fira Code
- NEVER use other fonts

## Cluster Architecture

- `useClusterQuery()` — all data queries key off active cluster
- `useActiveCluster()` — current cluster ID
- API client adds `?cluster=<id>` and `X-Cluster-Context` header
- Chat state is per-cluster (chatStore.js)
- ClusterPickerView handles workspace selection with full platform support

## Revert Instructions

```bash
# Revert design system only (keeps all existing code intact)
rm -rf console/src/design/
git checkout HEAD -- console/src/App.jsx
git commit -m "Remove design system components"
```
