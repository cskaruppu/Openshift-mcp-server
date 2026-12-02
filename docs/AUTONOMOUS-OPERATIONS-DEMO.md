# Autonomous operations: what is there and how to demo it

All of this is inside **AI Intelligence** for the chosen cluster. No new top-level tabs.

## The 10-minute demo story

1. **Needs you.** One live problem and one card.
   - What's happening, the root cause (with confidence, evidence and the model that found it), and the fix.
   - **Safe to apply ✓:** the fix was tried on a copy of the cluster in Ops Twin, with the checks and a risk score.
   - Approve. Mention that the war room and ServiceNow follow automatically.
2. **Insights** on the same card.
   - The timeline (what happened when) and "has this happened before" (each fix and how long it held).
   - The **permanent fix**, then click **Adopt as automation**.
   - For SEV-1 the **war room** is at the top: AI updates, owner, status, next step, and the customer status update drafted by AI. Publish it.
3. **Automation → Learning loop.** The adopted fix watches in Shadow. After 5 matches a person activates it. Show the "handled without a person" trend.
4. **Prevent → Service levels.** Error budgets per service. A budget burning 14.4× makes the incident SEV-1 and holds changes; Needs you is ordered by burn.
5. **Prevent → Change risk.** Score a rollout and explain why it's held. Show the gate your pipeline / Argo CD calls.
6. **Automation → Agent network.** Who is connected (ServiceNow, Dynatrace/Datadog, Git/Argo CD, Teams), and the conversation for the incident you just handled.

## Features and settings

| Feature | Where | How it works | Settings |
|---|---|---|---|
| Safe to apply | Needs you card | The proposed fix is simulated on the Ops Twin: node fit, quota, rollout surge room, PodDisruptionBudget, node pressure, evictions. It gives a risk score 0–100 with reasons (fix risk, single replica, failed checks, tier, production, freeze, similar fixes verified). Runs when the card opens, again after 10 min, or on request. | `OPS_TWIN_PROD_PATTERN` |
| Change risk | Prevent → Change risk | Scores a rollout from this cluster's change → incident history (incidents within 2 h of a change), version jump, `latest` tag, tier, peak hours, missing limits / readiness probe, single replica, open incident, error-budget burn. Holds at 70+, and always while the service's budget burns fast. | `CHANGE_RISK_HOLD` (70), `CHANGE_RISK_PEAK` ("Mon-Fri 08:00-20:00") |
| Deploy gate | pipeline / Argo CD PreSync | `GET /api/intelligence/change-risk/gate?cluster=…&namespace=…&workload=…&image=…` with an API token. **200** = allow, **409** = hold. A person's Canary / Approve / Block decision is followed for 24 h. | |
| Service levels | Prevent → Service levels | A target per service (namespace). It is measured from a Prometheus error-ratio query when given, otherwise from AI Operations' own SEV-1/2 incidents. Burn rate as in the Google SRE workbook. Every 5 min, a service burning 14.4× or more escalates its open incidents to SEV-1. | Edit services on the page |
| War room | Incident insights (SEV-1) | The AI posts each step (opened with root cause, fix ready, approved, resolved / rolled back / escalated) to the incident and to the notification channels (event type `warroom`). It keeps a live summary. People can post. The customer status update is drafted by AI and published by a person (event `status_update`). | `WARROOM_SEVERITIES` ("SEV-1"; e.g. "SEV-1,SEV-2") |
| Learning loop | Insights → Adopt; Automation → Learning loop | An adopted permanent fix is recorded, and added to the knowledge base as learned on this cluster. Shadow counts each later incident of the same problem. Ready after N matches; Active after a person approves. Includes an autonomy trend per month. | `LEARN_PROMOTE_AFTER` (5) |
| Agent network | Automation → Agent network | Connection status of ServiceNow, APM, Git/Argo CD and Teams/Slack, plus per-incident exchanges: ticket raised and resolved, APM user impact, Ops Twin simulation, approval, Git pull request, Teams messages. | APM: `DYNATRACE_URL` + `DYNATRACE_API_TOKEN`, or `DATADOG_API_KEY` + `DATADOG_APP_KEY` (+ `DATADOG_SITE`) |

## Notes

- **Teams channels.** Today the product posts through notification channels (Teams / Slack webhooks), which cannot create a channel per incident. War-room updates go to your configured channel. A channel per incident needs a Microsoft Teams app registration (Graph API).
- **Learned fixes are not executed blindly.** Shadow records what the fix would do. Active makes it the known fix shown on the card and gives it to the root cause engine. Automatic execution still goes through the auto-remediation policy and its fix types.
- **APM queries are best effort,** with an 8 s timeout. When none is configured, the agent shows as not connected and nothing is sent.
