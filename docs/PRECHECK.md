# Pre-deployment checks

Catch a broken change before it rolls out.

| Check | Fails when |
|---|---|
| Image exists in the registry | the registry answers 404 for the tag or digest (Docker Hub, Quay and other OCI registries; OpenShift's internal registry through ImageStreamTags) |
| Memory limit not below measured peak | the new limit is below the 7-day peak from Prometheus; the safe value is peak + 25 %, rounded up to 32 Mi |
| Probe ports match the container | a probe uses a port (number or name) the container does not declare |
| Tier-1 services keep 2+ replicas | (risk) a namespace labelled `tcs.com/tier=1` runs one replica |
| No image tag 'latest' | (risk) the tag is not pinned |
| Not during peak hours | (risk) inside `CHANGE_RISK_PEAK` |

A check that cannot run (registry not reachable, private image without a pull
secret, no Prometheus) is "not checked" and never blocks.

## Modes

Automation → Auto-remediation → Pre-deployment checks.

- **Off**: not checked.
- **Warn** (default, `PRECHECK_MODE`): shown and recorded, never blocks.
- **Enforce**: a failing check holds the change.

A change of mode is proposed by one admin and approved by a second (direct when
sign-in is off). Every check, override, applied safe value and undo is audited.

## Where it runs

- **Pipeline**: `GET /api/intelligence/change-risk/gate?namespace=…&workload=…&image=…`
  answers 200 (go ahead) or 409 (held). The same checks run in Prevent → Change risk.
- **OpenShift**: `DEPLOY_PRECHECK=true ./deploy/dashboard/deploy.sh` installs a
  ValidatingWebhookConfiguration (failurePolicy Ignore, service-ca certificate)
  for Deployments in **every application namespace**. OpenShift and Kubernetes
  system namespaces and `openshift-mcp` are never checked. To leave a namespace out:

  ```bash
  oc label namespace <name> tcs.com/precheck=false
  ```

  Warn mode prints a warning after `oc`; Enforce refuses the change with the reason
  and a link. The webhook is installed on the cluster where the console runs.

## Private registries

Mount a `.dockerconfigjson` (a read-only pull secret) into the server and set
`PRECHECK_PULL_SECRET` to its path. The hub must reach the registry over HTTPS.

## Actions on a result

- **Apply the safe value**: patches the memory limit (dry run first).
- **Undo the change**: restores the previous image or limit (admission results).
- **Override with reason**: Admin, recorded in Audit.
