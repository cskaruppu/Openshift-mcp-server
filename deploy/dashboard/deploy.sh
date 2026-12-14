#!/usr/bin/env bash
# ============================================================================
# TCS Agentic AI — MANAGEMENT BUNDLE deployment (deploy once, on one cluster)
# ============================================================================
#
# Deploys the complete management plane as ONE unit:
#
#   ┌────────────── Management Bundle ───────────────┐
#   │  Dashboard (React + nginx)    — stateless UI   │
#   │  Control Plane (MCP_MODE=control) — API + auth │
#   │  PostgreSQL (StatefulSet PVC) — all state      │
#   │  Redis                        — LLM reply cache│
#   └────────────────────────────────────────────────┘
#
# Every dashboard change (settings, chats, audit, incidents, KB, rules) is
# stored in PostgreSQL. The bundle is deployed ONCE and is NOT touched when
# MCP servers are refreshed — its data lives on PersistentVolumeClaims.
#
# The MCP server (the per-cluster data plane) is deployed separately with
# ./deploy/mcp/deploy.sh on EVERY cluster — including this one. This follows
# the ACM/Rancher pattern where the hub registers itself as a managed cluster.
#
# Prerequisites:
#   - oc (OpenShift) or kubectl logged in to the management cluster
#   - podman or docker available for image builds
#   - quay.io login configured (podman login quay.io)
#
# Usage:
#   ./deploy/dashboard/deploy.sh              # Full deploy (build + push + apply)
#   ./deploy/dashboard/deploy.sh --no-build   # Apply manifests only (images already pushed)
#   ./deploy/dashboard/deploy.sh --no-pull    # Skip git pull
#   ./deploy/dashboard/deploy.sh --fresh      # Build without the layer cache (slow; after base-image updates)
#   -n custom-namespace                       # Custom namespace (default: openshift-mcp)
#   ./deploy/dashboard/deploy.sh --status     # Check current deployment status
#   ./deploy/dashboard/deploy.sh --rollback   # Rollback to previous revision
#
# Environment variables (optional):
#   MCP_IMAGE       - Override MCP server image
#   DASHBOARD_IMAGE - Override dashboard image
#   NEO4J_IMAGE     - Override the Neo4j image (default quay.io/karuppucs/mcp-neo4j:5.26)
#   DEPLOY_NEO4J    - false to skip Neo4j (default true)
#   DEPLOY_PRECHECK - true to install the pre-deployment checks admission webhook (default false)
#   NEO4J_GDS       - false to build Neo4j without Graph Data Science (default true)
#   NEO4J_GDS_VERSION - Graph Data Science version for Neo4j 5.26 (default 2.13.4)
#   NEO4J_REBUILD   - true to rebuild + push the Neo4j image even when unchanged
#                     (it is otherwise built once and reused: it never changes with the code)
#   BUILD_PARALLEL  - false to build / push the two images one after the other
#   AUTH_MODE       - token | password | none (default: token)
#   LLM_PROVIDER    - azure | openai | anthropic | ollama | none
#   HOST_ALIASES    - lab names to pin in the control plane's /etc/hosts:
#                     "host=ip" or "host@dns-ip" (looked up now), comma-separated
#                     (default: api.aiinfra.tcs.local@10.131.16.39)
#
# ============================================================================

set -euo pipefail

# ---------------------------------------------------------------------------
# Defaults
# ---------------------------------------------------------------------------
NS="${NAMESPACE:-openshift-mcp}"
MCP_IMAGE="${MCP_IMAGE:-quay.io/karuppucs/openshift-mcp-server:latest}"
DASHBOARD_IMAGE="${DASHBOARD_IMAGE:-quay.io/karuppucs/mcp-dashboard:latest}"
# Neo4j for the knowledge graph, built from deploy/neo4j/Containerfile (official
# Neo4j Community + Graph Data Science baked in, OpenShift-ready).
NEO4J_IMAGE="${NEO4J_IMAGE:-quay.io/karuppucs/mcp-neo4j:5.26}"
BUILD=true
GIT_PULL=true
ACTION="deploy"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
K8S_DIR="$SCRIPT_DIR/manifests"

# Detect CLI (oc or kubectl)
if command -v oc &>/dev/null; then
  CLI="oc"
elif command -v kubectl &>/dev/null; then
  CLI="kubectl"
else
  echo "ERROR: Neither 'oc' nor 'kubectl' found. Install one first."
  exit 1
fi

# Detect container runtime
if command -v podman &>/dev/null; then
  RUNTIME="podman"
elif command -v docker &>/dev/null; then
  RUNTIME="docker"
else
  RUNTIME=""
fi

# ---------------------------------------------------------------------------
# Parse arguments
# ---------------------------------------------------------------------------
while [[ $# -gt 0 ]]; do
  case "$1" in
    -n|--namespace)  NS="$2"; shift 2 ;;
    --no-build)      BUILD=false; shift ;;
    --no-pull)       GIT_PULL=false; shift ;;
    --fresh)         FRESH=true; shift ;;
    --status)        ACTION="status"; shift ;;
    --rollback)      ACTION="rollback"; shift ;;
    -h|--help)
      sed -n '2,/^$/p' "$0" | sed 's/^# \?//'
      exit 0
      ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
STEPS=0
STEP=0
next() { STEP=$((STEP + 1)); echo ""; echo "[$STEP/$STEPS] $1"; }

hub_url() {
  if [ "$CLI" = "oc" ]; then
    oc get route mcp-dashboard -n "$NS" -o jsonpath='https://{.spec.host}' 2>/dev/null || echo ""
  else
    kubectl get ingress mcp-dashboard -n "$NS" -o jsonpath='https://{.spec.rules[0].host}' 2>/dev/null || echo ""
  fi
}

push_with_retry() {
  local img="$1"
  local attempt=0 max=4 delay=2
  while [ $attempt -lt $max ]; do
    if $RUNTIME push "$img" 2>&1; then
      echo "  Push complete: $img"
      return 0
    fi
    attempt=$((attempt + 1))
    if [ $attempt -lt $max ]; then
      echo "  Push failed (attempt $attempt/$max). Retrying in ${delay}s..."
      sleep $delay; delay=$((delay * 2))
    else
      echo "  ERROR: Push failed after $max attempts."
      return 1
    fi
  done
}

# ---------------------------------------------------------------------------
# Status
# ---------------------------------------------------------------------------
if [ "$ACTION" = "status" ]; then
  echo "============================================"
  echo " TCS Agentic AI — Management Bundle Status"
  echo " Namespace: $NS"
  echo "============================================"
  echo ""
  echo "--- Pods ---"
  $CLI get pods -n "$NS" -o wide 2>/dev/null || echo "  No pods found"
  echo ""
  echo "--- Deployments ---"
  $CLI get deploy -n "$NS" 2>/dev/null || echo "  No deployments found"
  echo ""
  echo "--- Services ---"
  $CLI get svc -n "$NS" 2>/dev/null || echo "  No services found"
  echo ""
  if [ "$CLI" = "oc" ]; then
    echo "--- Routes ---"
    oc get routes -n "$NS" 2>/dev/null || echo "  No routes found"
  fi
  echo ""
  echo "--- Knowledge graph (Neo4j) ---"
  if $CLI get deploy agentic-ai-neo4j -n "$NS" &>/dev/null; then
    echo "  Neo4j:      $($CLI get deploy agentic-ai-neo4j -n "$NS" -o jsonpath='{.status.readyReplicas}/{.spec.replicas}' 2>/dev/null) ready"
    echo "  GDS plugin: $($CLI get deploy agentic-ai-neo4j -n "$NS" -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="NEO4J_PLUGINS")].value}' 2>/dev/null || true)"
    echo "  Control plane NEO4J_URL: $($CLI -n "$NS" set env deploy/agentic-ai-control-plane --list 2>/dev/null | grep -q '^NEO4J_URL\|NEO4J_URL from' && echo set || echo 'not set — restart the control plane')"
  else
    echo "  Not deployed (run deploy.sh without DEPLOY_NEO4J=false)"
  fi
  echo ""
  URL=$(hub_url)
  if [ -n "$URL" ]; then
    echo "--- Health Check ---"
    echo "  Dashboard: $(curl -sk -o /dev/null -w '%{http_code}' "${URL}/nginx-health" 2>/dev/null || echo 'unreachable')"
    echo "  MCP API:   $(curl -sk "${URL}/api/auth/status" 2>/dev/null | head -c 200 || echo 'unreachable')"
    echo ""
    echo "--- Connected Spokes ---"
    curl -sk "${URL}/api/spoke/status" 2>/dev/null | head -c 500 || echo "  Cannot reach hub"
    echo ""
  fi
  echo ""
  echo "Dashboard: ${URL:-'(no route/ingress found)'}"
  exit 0
fi

# ---------------------------------------------------------------------------
# Rollback
# ---------------------------------------------------------------------------
if [ "$ACTION" = "rollback" ]; then
  echo "============================================"
  echo " TCS Agentic AI — Management Bundle Rollback"
  echo " Namespace: $NS"
  echo "============================================"
  echo ""
  echo "Rolling back control plane..."
  $CLI rollout undo deployment/agentic-ai-control-plane -n "$NS"
  echo "Rolling back dashboard..."
  $CLI rollout undo deployment/agentic-ai-dashboard -n "$NS"
  echo "Waiting for rollout..."
  $CLI rollout status deployment/agentic-ai-control-plane -n "$NS" --timeout=120s
  $CLI rollout status deployment/agentic-ai-dashboard -n "$NS" --timeout=120s
  echo ""
  echo "Rollback complete."
  $CLI get pods -n "$NS" -o wide
  exit 0
fi

# ---------------------------------------------------------------------------
# Deploy
# ---------------------------------------------------------------------------
STEPS=10

echo "============================================"
echo " TCS Agentic AI — Management Bundle"
echo "============================================"
echo " Namespace       : $NS"
echo " MCP Server Image: $MCP_IMAGE"
echo " Dashboard Image : $DASHBOARD_IMAGE"
echo " Neo4j Image     : $([ "${DEPLOY_NEO4J:-true}" = "true" ] && echo "$NEO4J_IMAGE" || echo "(skipped)")"
echo " Build           : $BUILD"
echo " CLI             : $CLI"
echo " Runtime         : ${RUNTIME:-'(none — build disabled)'}"
echo ""
echo " Components (deployed once, persisted on PVCs):"
echo "   [1] Control Plane — API + auth + federation routing (stateless)"
echo "   [2] Dashboard     — React + Nginx (stateless UI)"
echo "   [3] PostgreSQL    — all state (StatefulSet PVC)"
echo "   [4] Redis         — LLM reply cache"
echo ""
echo " The per-cluster MCP server is deployed separately:"
echo "   ./deploy/mcp/deploy.sh   (run on EVERY cluster, incl. this one)"
echo "============================================"

# 1. Git pull — force-match remote so the build always uses the latest code
next "Pulling latest code..."
if $GIT_PULL && $BUILD && [ -d "$REPO_ROOT/.git" ]; then
  cd "$REPO_ROOT"
  BRANCH="${DEPLOY_BRANCH:-$(git rev-parse --abbrev-ref HEAD)}"
  git fetch origin "$BRANCH" 2>/dev/null || true
  git reset --hard "origin/$BRANCH" 2>/dev/null || git pull origin "$BRANCH" --rebase 2>/dev/null || echo "  (pull skipped)"
  echo "  Branch: $BRANCH — $(git log --oneline -1)"
else
  echo "  Skipped (--no-build or --no-pull)"
fi

# 2. Build and push BOTH images
next "Building container images..."
if $BUILD; then
  if [ -z "$RUNTIME" ]; then
    echo "  ERROR: No container runtime found. Use --no-build."
    exit 1
  fi
  cd "$REPO_ROOT"

  # BUILD_HASH is baked into the image and used for: (a) chat cache
  # invalidation on redeploy, (b) image-drift detection across clusters
  # ("Update Available" badge). Unique per commit; a time suffix is added
  # when the working tree has uncommitted changes so rebuilds still differ.
  BUILD_HASH=$(git rev-parse --short HEAD 2>/dev/null || date +%Y%m%d%H%M%S)
  if ! git diff --quiet 2>/dev/null || ! git diff --cached --quiet 2>/dev/null; then
    BUILD_HASH="${BUILD_HASH}-$(date +%H%M%S)"
  fi
  # Layer cache on by default: both Dockerfiles copy package*.json before
  # `npm ci`, so dependencies are reinstalled only when they change, while any
  # code change still rebuilds. --fresh forces a full rebuild.
  CACHE_FLAG=""; [ "${FRESH:-false}" = "true" ] && CACHE_FLAG="--no-cache"
  LOGDIR=$(mktemp -d)
  build_one() { # name logfile args...
    local name="$1" log="$2"; shift 2
    if "$RUNTIME" build "$@" >"$log" 2>&1; then echo "  ✓ $name image built"; return 0; fi
    echo "  ERROR: $name image build failed — last lines:"; tail -n 30 "$log" | sed 's/^/    /'; return 1
  }
  echo "  Building MCP server (BUILD_HASH=$BUILD_HASH) and Dashboard images${CACHE_FLAG:+ (no cache)}..."
  if [ "${BUILD_PARALLEL:-true}" = "true" ]; then
    build_one "MCP server" "$LOGDIR/mcp.log" $CACHE_FLAG --build-arg BUILD_HASH="$BUILD_HASH" --build-arg TEMPLATE_TOOLS="${TEMPLATE_TOOLS:-true}" -t "$MCP_IMAGE" -f Dockerfile . & P1=$!
    build_one "Dashboard" "$LOGDIR/dash.log" $CACHE_FLAG -t "$DASHBOARD_IMAGE" -f console/Dockerfile console/ & P2=$!
    wait $P1 || exit 1; wait $P2 || exit 1
  else
    build_one "MCP server" "$LOGDIR/mcp.log" $CACHE_FLAG --build-arg BUILD_HASH="$BUILD_HASH" --build-arg TEMPLATE_TOOLS="${TEMPLATE_TOOLS:-true}" -t "$MCP_IMAGE" -f Dockerfile . || exit 1
    build_one "Dashboard" "$LOGDIR/dash.log" $CACHE_FLAG -t "$DASHBOARD_IMAGE" -f console/Dockerfile console/ || exit 1
  fi

  # Neo4j never changes with the code: build and push it once per Containerfile /
  # GDS version, then reuse it. NEO4J_REBUILD=true forces it.
  NEO4J_PUSH=false
  if [ "${DEPLOY_NEO4J:-true}" = "true" ]; then
    NEO4J_SIG=$( { cat deploy/neo4j/Containerfile; echo "${NEO4J_GDS:-true} ${NEO4J_GDS_VERSION:-2.13.4} $NEO4J_IMAGE"; } | (sha256sum 2>/dev/null || shasum -a 256) | cut -c1-16)
    NEO4J_STAMP="${XDG_CACHE_HOME:-$HOME/.cache}/tcs-agentic/neo4j-$NEO4J_SIG"
    if [ -f "$NEO4J_STAMP" ] && [ "${NEO4J_REBUILD:-false}" != "true" ]; then
      echo "  Neo4j image unchanged since it was last pushed — reused (NEO4J_REBUILD=true to rebuild)"
    else
      echo "  Building Neo4j image (Graph Data Science: ${NEO4J_GDS:-true})..."
      if "$RUNTIME" build --build-arg GDS="${NEO4J_GDS:-true}" --build-arg GDS_VERSION="${NEO4J_GDS_VERSION:-2.13.4}" \
           -t "$NEO4J_IMAGE" -f deploy/neo4j/Containerfile deploy/neo4j/ >"$LOGDIR/neo4j.log" 2>&1; then
        NEO4J_PUSH=true; echo "  ✓ Neo4j image built"
      else
        echo "  ⚠  Neo4j image build failed; the knowledge graph still works without Neo4j"
      fi
    fi
  fi

  echo "  Pushing images..."
  if [ "${BUILD_PARALLEL:-true}" = "true" ]; then
    push_with_retry "$MCP_IMAGE" & P1=$!
    push_with_retry "$DASHBOARD_IMAGE" & P2=$!
    wait $P1 || exit 1; wait $P2 || exit 1
  else
    push_with_retry "$MCP_IMAGE" || exit 1
    push_with_retry "$DASHBOARD_IMAGE" || exit 1
  fi
  if [ "$NEO4J_PUSH" = "true" ] && push_with_retry "$NEO4J_IMAGE"; then
    mkdir -p "$(dirname "$NEO4J_STAMP")" && touch "$NEO4J_STAMP"
  fi
  rm -rf "$LOGDIR"
else
  echo "  Skipped (--no-build)"
fi

# 3. Namespace and RBAC
next "Applying namespace, service account, RBAC..."
$CLI apply -f "$K8S_DIR/namespace.yaml"

if [ "$NS" != "openshift-mcp" ]; then
  echo "  (Patching manifests for namespace: $NS)"
  for f in "$K8S_DIR"/*.yaml; do
    sed -i "s/namespace: openshift-mcp/namespace: $NS/g" "$f"
  done
fi
$CLI apply -f "$K8S_DIR/serviceaccount.yaml"

# 4. Secrets and config
next "Applying secrets, configmap, network policy..."

# Auto-generate a real API token if the secret still has the CHANGEME placeholder
EXISTING_TOKEN=$($CLI get secret agentic-ai-server-secrets -n "$NS" -o jsonpath='{.data.MCP_API_TOKEN}' 2>/dev/null | base64 -d 2>/dev/null || echo "")
if [ -z "$EXISTING_TOKEN" ] || [ "$EXISTING_TOKEN" = "CHANGEME" ]; then
  GENERATED_TOKEN=$(openssl rand -hex 32 2>/dev/null || head -c 64 /dev/urandom | od -An -tx1 | tr -d ' \n' | head -c 64)
  echo "  Generating secure API token (MCP_API_TOKEN)..."
  # Apply the base secret first, then patch with the generated token
  $CLI apply -f "$K8S_DIR/secret.yaml"
  $CLI patch secret agentic-ai-server-secrets -n "$NS" --type merge \
    -p "{\"stringData\":{\"MCP_API_TOKEN\":\"$GENERATED_TOKEN\",\"MCP_ADMIN_PASSWORD\":\"$GENERATED_TOKEN\"}}"
  echo "  ✓ API token generated and stored in secret"
else
  echo "  Using existing API token from secret"
  $CLI apply -f "$K8S_DIR/secret.yaml"
  # Restore the real token (apply may have overwritten it with CHANGEME from the manifest)
  $CLI patch secret agentic-ai-server-secrets -n "$NS" --type merge \
    -p "{\"stringData\":{\"MCP_API_TOKEN\":\"$EXISTING_TOKEN\"}}"
fi
$CLI apply -f "$K8S_DIR/configmap.yaml"
$CLI apply -f "$K8S_DIR/networkpolicy.yaml" 2>/dev/null || true

# 5. DNS forwarding for spoke cluster hostnames
next "Configuring DNS forwarding for spoke clusters..."
# Extract SPOKE_DNS_SERVER from configmap (hardcoded 10.131.19.154 for caaslab)
SPOKE_DNS=$($CLI get configmap agentic-ai-server-config -n "$NS" -o jsonpath='{.data.SPOKE_DNS_SERVER}' 2>/dev/null || echo "")
if [ "$CLI" = "oc" ] && [ -n "$SPOKE_DNS" ]; then
  # Add DNS Operator forwarding rules for spoke zones so CoreDNS can resolve
  # spoke Route hostnames (e.g. *.apps.ocp.caaslab.local) via the custom DNS.
  echo "  Adding DNS forwarding rules for spoke zones → $SPOKE_DNS"
  # Check current forwarding config
  EXISTING_FWD=$(oc get dns.operator/default -o jsonpath='{.spec.servers}' 2>/dev/null || echo "")
  if echo "$EXISTING_FWD" | grep -q "$SPOKE_DNS" 2>/dev/null; then
    echo "  DNS forwarding already configured for $SPOKE_DNS — skipping"
  else
    oc patch dns.operator/default --type=merge -p "$(cat <<DNSPATCH
{
  "spec": {
    "servers": [
      {
        "name": "spoke-caaslab-dns",
        "zones": ["ocp.caaslab.local"],
        "forwardPlugin": {
          "upstreams": ["$SPOKE_DNS"],
          "policy": "Random"
        }
      }
    ]
  }
}
DNSPATCH
)" 2>/dev/null && echo "  ✓ DNS Operator forwarding configured" || echo "  ⚠  DNS Operator patch skipped (may need admin privileges)"
  fi
else
  echo "  Skipped (not OpenShift or no SPOKE_DNS_SERVER configured)"
fi

# 6. Persistent storage and data stores
next "Deploying PostgreSQL and Redis..."
# Persistence lives here: PostgreSQL's StatefulSet volumeClaimTemplate.
# Dashboard and MCP server pods are stateless and carry no PVC.
$CLI apply -f "$K8S_DIR/postgres.yaml" 2>&1 | grep -v "is invalid" || true
# Redis password: created once with a random value, kept across redeploys,
# never written to the repository or printed.
if ! $CLI get secret mcp-redis-auth -n "$NS" &>/dev/null; then
  REDIS_PW=$(openssl rand -hex 24 2>/dev/null || head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  printf '%s' "$REDIS_PW" | $CLI create secret generic mcp-redis-auth -n "$NS" --from-file=password=/dev/stdin >/dev/null \
    && echo "  ✓ Redis password created (Secret mcp-redis-auth)" && REDIS_NEW=true
  unset REDIS_PW
fi
$CLI apply -f "$K8S_DIR/redis.yaml" 2>&1 | grep -v "is invalid" || true
# Neo4j for the fleet knowledge graph: on by default (DEPLOY_NEO4J=false to skip).
# Without it the graph is kept in memory and PostgreSQL, and "Ask the graph" is off.
# The image (NEO4J_IMAGE) is built from deploy/neo4j/Containerfile with Graph Data
# Science inside, so the pod needs no internet; NEO4J_GDS=false builds it without.
if [ "${DEPLOY_NEO4J:-true}" = "true" ]; then
  if ! $CLI get secret mcp-neo4j-auth -n "$NS" &>/dev/null; then
    NEO_PW=$(openssl rand -hex 24 2>/dev/null || head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
    printf '%s' "$NEO_PW" | $CLI create secret generic mcp-neo4j-auth -n "$NS" --from-file=password=/dev/stdin \
      --from-literal=url="bolt://mcp-neo4j.$NS.svc.cluster.local:7687" >/dev/null \
      && echo "  ✓ Neo4j password created (Secret mcp-neo4j-auth)" && NEO4J_NEW=true
    unset NEO_PW
  fi
  $CLI apply -f "$K8S_DIR/neo4j.yaml" 2>&1 | grep -v "is invalid" || true
  $CLI -n "$NS" set image deployment/agentic-ai-neo4j neo4j="$NEO4J_IMAGE" >/dev/null 2>&1 || true
  # The plugin is baked into the image; no download when the pod starts.
  $CLI -n "$NS" set env deploy/agentic-ai-neo4j NEO4J_PLUGINS- NEO4J_server_directories_plugins- >/dev/null 2>&1 || true
  echo "  ✓ Neo4j applied for the knowledge graph: $NEO4J_IMAGE"
fi

# Pre-deployment checks webhook (optional): checks deployments in every application namespace
# (system namespaces and tcs.com/precheck=false are skipped); warn or enforce is set in the console;
# never blocks if the hub is down.
if [ "${DEPLOY_PRECHECK:-false}" = "true" ]; then
  $CLI apply -f "$K8S_DIR/precheck-webhook.yaml" 2>&1 | grep -v "is invalid" || true
  echo "  ✓ Pre-deployment checks webhook applied (all application namespaces; opt one out: oc label ns <name> tcs.com/precheck=false)"
fi

# 7. Control Plane deployment (MCP_MODE=control — global routes, persistence,
#    federation routing only; data-plane queries are delegated to the MCP
#    server pods registered from each cluster)
next "Deploying Control Plane (MCP_MODE=control)..."
$CLI apply -f "$K8S_DIR/deployment.yaml"
$CLI apply -f "$K8S_DIR/service.yaml"
# The control plane reads NEO4J_URL / REDIS_PASSWORD from Secrets only at start:
# restart it when one of those Secrets was just created.
if [ "${NEO4J_NEW:-false}" = "true" ] || [ "${REDIS_NEW:-false}" = "true" ]; then
  $CLI -n "$NS" rollout restart deployment/agentic-ai-control-plane >/dev/null 2>&1 \
    && echo "  ✓ Control plane restarted to pick up the new Neo4j / Redis settings"
fi
$CLI set image deployment/agentic-ai-control-plane agentic-ai-control-plane="$MCP_IMAGE" -n "$NS" 2>/dev/null || true
# Host aliases: lab names the hub's DNS does not know, pinned in the control
# plane's /etc/hosts. Each entry is "hostname=ip", or "hostname@dns-ip" to look
# the address up on that DNS server now (from this machine). Entries already on
# the deployment (e.g. the 10.131.74.x ones) are kept: the patch merges by IP.
HOST_ALIASES="${HOST_ALIASES:-api.aiinfra.tcs.local@10.131.16.39}"
if [ -n "$HOST_ALIASES" ]; then
  ALIASES_JSON=""
  for entry in $(echo "$HOST_ALIASES" | tr ',' ' '); do
    host=""; ip=""; dns=""
    case "$entry" in
      *=*) host="${entry%%=*}"; ip="${entry#*=}" ;;
      *@*) host="${entry%%@*}"; dns="${entry#*@}"
           ip=$( (dig +short "@$dns" "$host" A 2>/dev/null || true) | grep -E '^[0-9]+(\.[0-9]+){3}$' | head -1 || true)
           [ -z "$ip" ] && ip=$( (nslookup "$host" "$dns" 2>/dev/null || true) | awk '/^Address: /{print $2}' | grep -E '^[0-9]+(\.[0-9]+){3}$' | head -1 || true) ;;
      *) echo "  ⚠  Skipping host alias '$entry' (use hostname=ip or hostname@dns-ip)"; continue ;;
    esac
    if ! echo "$ip" | grep -qE '^[0-9]+(\.[0-9]+){3}$'; then
      echo "  ⚠  Could not resolve $host${dns:+ via $dns} — skipping (set HOST_ALIASES=\"$host=<ip>\" instead)"; continue
    fi
    echo "  Host alias: $host → $ip"
    ALIASES_JSON="$ALIASES_JSON${ALIASES_JSON:+,}{\"ip\":\"$ip\",\"hostnames\":[\"$host\"]}"
  done
  if [ -n "$ALIASES_JSON" ]; then
    $CLI -n "$NS" patch deployment agentic-ai-control-plane --type strategic \
      -p "{\"spec\":{\"template\":{\"spec\":{\"hostAliases\":[$ALIASES_JSON]}}}}" >/dev/null \
      && echo "  ✓ Host aliases set on agentic-ai-control-plane" || echo "  ⚠  Could not set host aliases"
  fi
fi
# Control plane is internal-only — remove any legacy external route from prior deploys.
if [ "$CLI" = "oc" ]; then
  oc delete route agentic-ai-server -n "$NS" --ignore-not-found 2>/dev/null || true
  oc delete route agentic-ai-control-plane -n "$NS" --ignore-not-found 2>/dev/null || true
fi

# 8. Dashboard deployment (separate pod — React + Nginx, stateless)
#    Applies deploy/dashboard/manifests/dashboard-deployment.yaml, which carries the
#    PersistentVolumeClaim (persistence) + OpenShift-safe volume mounts
#    (/tmp, /var/cache/nginx, /var/run) so Nginx runs under a random UID.
next "Deploying Dashboard (React + Nginx)..."
if [ "$CLI" = "oc" ]; then
  $CLI apply -f "$K8S_DIR/dashboard-deployment.yaml"
else
  # Non-OpenShift: apply everything except the Route (Ingress would be set up separately)
  $CLI apply -f "$K8S_DIR/dashboard-deployment.yaml" 2>&1 | grep -v 'route.openshift.io' || true
fi
$CLI set image deployment/agentic-ai-dashboard dashboard="$DASHBOARD_IMAGE" -n "$NS" 2>/dev/null || true

# 9. Restart and verify — timestamp annotation forces pod recreation and
#    guarantees fresh image pull even when manifest/tag haven't changed.
next "Restarting deployments to pick up new images..."
REDEPLOY_TS="$(date -u +'%Y-%m-%dT%H:%M:%SZ')"
$CLI patch deployment agentic-ai-control-plane -n "$NS" --type merge \
  -p "{\"spec\":{\"template\":{\"metadata\":{\"annotations\":{\"tcs.com/redeployed-at\":\"$REDEPLOY_TS\"}}}}}"
$CLI patch deployment agentic-ai-dashboard -n "$NS" --type merge \
  -p "{\"spec\":{\"template\":{\"metadata\":{\"annotations\":{\"tcs.com/redeployed-at\":\"$REDEPLOY_TS\"}}}}}"
echo "  Waiting for Control Plane and Dashboard (in parallel)..."
$CLI rollout status deployment/agentic-ai-control-plane -n "$NS" --timeout=180s & W1=$!
$CLI rollout status deployment/agentic-ai-dashboard -n "$NS" --timeout=180s & W2=$!
RC1=0; RC2=0; wait $W1 || RC1=$?; wait $W2 || RC2=$?
if [ $RC1 -ne 0 ]; then echo "  ⚠  Control Plane did not finish rolling out in 180s — check: $CLI get pods -n $NS"; fi
if [ $RC2 -ne 0 ]; then echo "  ⚠  Dashboard did not finish rolling out in 180s — check: $CLI get pods -n $NS"; fi
if [ $RC1 -ne 0 ] || [ $RC2 -ne 0 ]; then exit 1; fi

echo ""
echo "--- Pod Status ---"
$CLI get pods -n "$NS" -o wide
echo ""

URL=$(hub_url)

# 10. Summary
next "Deployment complete!"

echo ""
echo "============================================"
echo " Management Bundle deployment complete!"
echo "============================================"
echo ""
echo " Deployed (once — MCP server refreshes never touch this bundle):"
echo "   ✓ Control Plane : $MCP_IMAGE${BUILD_HASH:+ (build $BUILD_HASH)}"
echo "   ✓ Dashboard     : $DASHBOARD_IMAGE"
echo "   ✓ PostgreSQL    : all state — settings, chats, audit, incidents, KB (PVC)"
echo "   ✓ Redis         : LLM reply cache"
echo ""
if [ -n "$URL" ]; then
  echo " Dashboard     : $URL"
  echo " API (via nginx): $URL/api/"
  echo " MCP (SSE)     : $URL/sse"
  echo " Health        : $URL/nginx-health"
  echo " Spoke Status  : $URL/api/spoke/status"
else
  echo " No route/ingress found."
  echo " Access via: $CLI port-forward svc/mcp-dashboard 8080:8080 -n $NS"
fi
echo ""
echo " Commit: $(git -C "$REPO_ROOT" log --oneline -1 2>/dev/null || echo 'N/A')"
echo ""

# Extract hub token for the spoke deploy command
HUB_TOKEN=$($CLI get secret agentic-ai-server-secrets -n "$NS" -o jsonpath='{.data.MCP_API_TOKEN}' 2>/dev/null | base64 -d 2>/dev/null || echo "")

echo " ─────────────────────────────────────────"
echo " NEXT STEP — Deploy the MCP server on EVERY cluster (incl. this one):"
echo " ─────────────────────────────────────────"
echo ""
if [ -n "$HUB_TOKEN" ] && [ "$HUB_TOKEN" != "CHANGEME" ]; then
  echo " [1] On THIS cluster (registers as the management cluster's data plane):"
  echo ""
  echo "   ./deploy/mcp/deploy.sh \\"
  echo "     --hub-url $URL \\"
  echo "     --hub-token $HUB_TOKEN \\"
  echo "     --cluster-name hub-cluster \\"
  echo "     --platform openshift \\"
  echo "     --tls-skip"
  echo ""
  echo " [2] On each ADDITIONAL cluster (replace <CLUSTER_NAME>, e.g. prod-east):"
  echo ""
  echo "   ./deploy/mcp/deploy.sh \\"
  echo "     --hub-url $URL \\"
  echo "     --hub-token $HUB_TOKEN \\"
  echo "     --cluster-name <CLUSTER_NAME> \\"
  echo "     --platform openshift \\"
  echo "     --tls-skip"
  echo ""
  echo " Code updates later: just click ⋮ → Redeploy on the cluster card —"
  echo " no need to rerun any script. This bundle stays untouched."
  echo ""
  echo " Hub API Token: $HUB_TOKEN"
else
  echo " ⚠  Hub token could not be retrieved. Set it manually:"
  echo "   $CLI -n $NS create secret generic agentic-ai-server-secrets \\"
  echo "     --from-literal=MCP_API_TOKEN=\$(openssl rand -hex 32) --dry-run=client -o yaml | $CLI apply -f -"
  echo "   Then re-run this script."
fi
echo ""
echo "============================================"
