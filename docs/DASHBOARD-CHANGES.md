# Dashboard — one layout, Needs you strip, richer cards

The Dashboard shows the cluster's **state**; AI Intelligence is where people **act**.
No widget was removed or moved. The Needs you strip is on the classic Dashboard.

| Change | What it does |
|---|---|
| Layouts | The classic Dashboard stays the default. The optional "new dashboard layout" (Settings → Appearance) is kept as a per-browser choice; it shows the same cards underneath, with its own status strip and Needs attention list. |
| Needs you strip | Top of the Dashboard: decisions waiting · fixes running (verifying n of 12) · predicted in 24 h · resolved today. Each part opens the AI Intelligence page where you act. Same data and selection as the Needs you tab, so counts match. One green line when all is calm. |
| Card links | Active Alerts → AI Intelligence → Incidents → Signals → Alerts. Pods at Risk → Signals → Detected now. (Both were already summary cards.) App Change Watcher, Health Timeline and Emergency Actions are unchanged: they do not repeat AI Intelligence, and Emergency Actions only seeds AI Chat (guardrails and approval apply). |
| Image Vulnerabilities | Already ranks by CISA KEV, FIRST EPSS and runtime exposure. Added: **trend** of "Fix now" vs last week, and the **owner** of each "Fix first" row (namespace label `owner` / `team` / `tcs.com/owner` / `app.kubernetes.io/owner` / `cost-center`, or annotation `openshift.io/requester`). |
| GPU Fleet | Already shows utilisation (DCGM), GPU memory, allocation and history. Added: **GPUs allocated but idle** (under 10% busy now), which pods hold them, and the **monthly cost** at the GPU rate. |
| Capacity | Added a **Capacity plan**: memory and CPU used vs requested vs limits (over 100% = overcommitted), **days until requests fill the nodes** at the last 7 days' growth, memory requested **if the largest node fails**, and memory asked for but not used. |
| Resource Optimization | Added **monthly savings** at the configured cost rates, an editor for the rates (admins: per CPU core-hour, per GiB memory-hour, per GPU-hour, currency), and **Right-size by Git PR** on each recommendation: a pull request on the Argo CD Application's repository changing the container's requests (limits unchanged); when the workload is not managed by Argo CD, the command to run through AI Chat or your change process. Nothing is applied to the cluster from the Dashboard. |

Data: `GET /api/dashboard/x/owners`, `GET /api/dashboard/x/trend?metric=&value=`,
`GET|PUT /api/dashboard/x/cost-rates`, `GET /api/dashboard/x/capacity-plan`
(Prometheus via kube-state-metrics and the metrics API), `POST /api/dashboard/x/rightsize`
(Operator role; uses the existing GITHUB_TOKEN / GITLAB_TOKEN). Right-size proposals are
recorded in the audit trail.
