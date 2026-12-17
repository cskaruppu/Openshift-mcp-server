#!/usr/bin/env node

/**
 * TCS Agentic AI Server
 * Model Context Protocol server for OpenShift Container Platform management
 * with ACM, Ansible Automation Platform, and ServiceNow integration.
 */

import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { execFile } from "node:child_process";
import { gzipSync } from "node:zlib";
import yaml from "js-yaml";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";

import { registerClusterTools } from "./tools/cluster.js";
import { registerNodeTools } from "./tools/nodes.js";
import { registerPodTools } from "./tools/pods.js";
import { registerNamespaceTools } from "./tools/namespaces.js";
import { registerDiagnosticTools } from "./tools/diagnostics.js";
import { registerServiceNowTools } from "./tools/servicenow.js";
import { registerAnsibleTools } from "./tools/ansible.js";
import { registerEmergencyTools } from "./tools/emergency.js";
import { registerACMTools } from "./tools/acm.js";
import { registerDashboardTools } from "./tools/dashboard.js";
import { registerWorkloadTools } from "./tools/workloads.js";
import { registerHelmTools } from "./tools/helm.js";
import { registerTektonTools } from "./tools/tekton.js";
import { registerKubeVirtTools } from "./tools/kubevirt.js";
import { registerNetworkTools } from "./tools/network.js";
import { registerGenericTools } from "./tools/generic.js";
import { registerMustGatherTools } from "./tools/mustgather.js";
import { registerMetricsTopTools } from "./tools/metrics-top.js";
import { registerPrometheusTools } from "./tools/prometheus-query.js";
import { registerOSSMTools } from "./tools/ossm.js";
import { registerGitOpsTools } from "./tools/gitops.js";
import { registerSecurityTools } from "./tools/security.js";
import { registerRecommendationTools } from "./tools/recommendations.js";
import { registerNotificationTools } from "./tools/notifications.js";
import { registerVeleroTools } from "./tools/velero.js";
import { registerComplianceTools } from "./tools/compliance.js";
import { registerDriftTools } from "./tools/drift.js";
import { registerImpactTools } from "./tools/impact.js";
import { registerOperatorDiagTools } from "./tools/operator-diag.js";
import { registerPolicyGenTools } from "./tools/policy-gen.js";
import { registerContainerizeTools } from "./tools/containerize.js";
import { registerSCCAdvisorTools } from "./tools/scc-advisor.js";
import { registerTimelineTools } from "./tools/timeline.js";
import { registerUpgradeAdvisorTools } from "./tools/upgrade-advisor.js";
import { registerBenchmarkTools } from "./tools/benchmarks.js";
import { registerProvisioningTools } from "./tools/provisioning.js";
import { registerPreflightTools } from "./tools/upgrade-preflight.js";
import { registerAppChangeWatcherTools, scanForChanges, getChangeLog, getWatchedNamespaces, getBaselines, discoverAppNamespaces, autoDiscoverAndWatch, scanGitOpsDrift, getChangeTimeline, getTimelineStats, addNamespaces, removeNamespaces, initNamespaceBaselines, acknowledgeChange, agreeChange, dismissChange, getWorkloadsByNamespace, getTrackedWorkloadCount, rehydrateTrackedNamespaces, initTrackedNamespaces, getChangeHistory, getLastScanTime, getLastChangeTime, getHealthStreak, analyzeChangeImpact, bulkAction, getWorkloadTimeline, scanConfigChanges, scoreNamespaceRecommendations, generateRiskExplanation, detectChangeCorrelations } from "./tools/app-change-watcher.js";
import { registerImageVulnScannerTools, runImageScan, getScanResults, getScanHistory, getComplianceCache, getImageAgeCache, detectScanSources } from "./tools/image-vulnerability-scanner.js";
import { authMiddleware, registerAuthRoutes, handleTokenLogin, handleUserManagement, getAuthMode, loadUserRoles, getUserRole, setUserRole, getAllUserRoles, checkPermission, getRoles, getUserNamespaces, canAccessNamespace, filterByNamespace, createUser, listUsers, changePassword, routeGuard } from "./services/auth.js";
import * as SEC from "./services/security/core.js";
import { runRCA, runNamespaceRCA, getActiveInvestigations, getRCAHistory } from "./tools/rca-engine.js";
import { getNetworkTopology, getClusterTopology, getExposedServices, getUnprotectedNamespaces } from "./tools/network-topology.js";
import { getNamespaceTopology } from "./tools/namespace-topology.js";
import { captureSnapshot as captureCapacitySnapshot, getCapacityForecast, getNamespaceForecasts, getCapacityHistory } from "./tools/capacity-forecast.js";
import { runComplianceScan, getComplianceResults, getComplianceScore, getComplianceHistory } from "./tools/compliance-scanner.js";
import { defineSLO, getSLOStatus, getAllSLOs, deleteSLO, calculateErrorBudget, loadSLOs, setPrometheusUrl, getPrometheusStatus } from "./tools/slo-tracker.js";
import { loadPolicies, getPolicies, getPolicy, createPolicy, updatePolicy, deletePolicy, evaluatePolicies, getClusterPolicies } from "./tools/policy-engine.js";
import { loadChannels, getChannels, createChannel, updateChannel, deleteChannel, testChannel, notify, getNotificationHistory } from "./services/notifications.js";
import { initAuditLog, logAuditEvent as logAuditTrailEvent, queryAuditLog, getAuditStats, exportAuditLog } from "./services/audit-log.js";
import { loadState, saveState } from "./utils/state-store.js";
import { generateAgentYAML } from "./utils/generate-agent-yaml.js";
import { recordIncidentResolution } from "./services/incident-rag.js";
import { initQueryTracer, getTraces, getTrace, getAgentAnalytics, getTraceStats } from "./services/query-tracer.js";
import { initIncidentManager, declareIncident, updateIncident, addTimelineEvent, getIncident, listIncidents, getIncidentStats as getLifecycleIncidentStats, resolveIncident, closeIncident } from "./services/incident-manager.js";
import { initChangeTimeline, recordChangeEvent, getTimeline as getChangeTimelineUnified, correlateAroundTime, getTimelineStats as getChangeTimelineStats } from "./services/change-timeline.js";
import { FRAMEWORKS, getFrameworkList, getFramework, evaluateFramework, evaluateAllFrameworks } from "./tools/compliance-frameworks.js";
import { handleSlackSlashCommand, handleSlackInteraction, handleTeamsAction, verifySlackSignature } from "./services/chatops.js";
import { parseDocx, parseMarkdownText, sectionsToMarkdown } from "./services/doc-parser.js";
import { extractAIS, validateAIS, calculateConfidence } from "./services/ais-extractor.js";
import { generateManifests, renderYaml, renderSingleYaml } from "./services/manifest-generator.js";
import { createDeployment, executeDeployment, rollbackDeployment, getDeploymentAnywhere, listDeploymentsAnywhere } from "./services/deployment-orchestrator.js";
import { applyResource, verifyNamespace, kindPath as deployKindPath, kindApiVersion as deployKindApiVersion, applyRank as deployApplyRank, manifestsFromBody } from "./services/deploy-verifier.js";
import { recordDeployment, updateDeployment, getDeploymentRecord, listDeploymentRecords } from "./services/doc-deploy-store.js";
import { registerDeployFromDocTools } from "./tools/deploy-from-doc.js";
import { handleDashboardAPI, handleLLMSettingsGet, handleLLMSettingsPost, handleLLMSettingsTest, handleServiceNowSettingsGet, handleServiceNowSettingsPost, handleServiceNowSettingsTest, handleVcenterSettingsGet, handleVcenterSettingsPost, handleVcenterSettingsTest, restoreVcenterSettings, vcSettingsStore, handleUpgradeAnalyze, handleUpgradeStart, handleUpgradeStatus, handleUpgradeDryRun, handleUpgradeChannel, handleCRStatusCheck, restoreServiceNowSettings, handleUpgradeOrchestrator, hydrateLLMDefaults, getActiveLLMConfig } from "./services/dashboard-api.js";
import { callLLM, llmEnabled } from "./services/llm.js";
import { generatePreAssessmentReport, generatePostAssessmentReport, generateReportHTML } from "./services/upgrade-report.js";
import { getKevSet, kevStatus } from "./services/kev-feed.js";
import { getEpssScores, epssStatus } from "./services/epss-feed.js";
import { collectRuntimeContext } from "./services/vuln-context.js";
import { enrichVuln, prioritizeImage, compareVulns, tierRank, aggregateCves, buildFunnel, TIERS } from "./services/vuln-priority.js";
import { handleChatAPI, handleExecuteAPI, handleChatCompareAPI, handleChatInvestigateAPI, handleChatRunbookAPI, handleFeedbackAPI, handleFeedbackStatsAPI, handleRiskAnalysisAPI, handleImageVulnAnalysisAPI, handleImageRemediationAPI, handleImageRemediateAPI, handleOptimizationAnalysisAPI, handleComplianceImpactAPI, handleGenerateManifestAPI, compileSOPPlan, handleSOPExecuteAPI, handleSOPRollbackAPI, trackSubmittedCR, handleFleetChatAPI, updateClusterDigest } from "./services/chat-api.js";
import { cisCheckManifests, scanManifestImages } from "./services/manifest-scan.js";
// The one DR readiness scorer, shared with the MCP tool, the dashboard widget
// and chat. getAgentCachedResponse() is synchronous, so this is a static import.
import { scoreDrReadiness } from "./tools/velero.js";
import { listProfiles, resolveProfile } from "./services/policy-profiles.js";
import { remediateManifests } from "./services/manifest-remediate.js";
import { checkAdmissionParity } from "./services/admission-parity.js";
import { buildGateRecord, verifyGateRecord, gateCoversManifests } from "./services/gate-record.js";
import { handleIncidentCorrelationAPI, handleTopologyExplainAPI, handleImageAnalysisAPI, handleApiMigrationAPI } from "./services/chat-api.js";
import { getDeprecatedAPIConsumers } from "./tools/api-consumers.js";
import { getGpuOverview, getGpuHistory, registerGpuTools } from "./tools/gpu-metrics.js";
import { registerOpsTwinTools } from "./tools/ops-twin-tools.js";
import { registerAccessTools } from "./tools/access-tools.js";
import { registerGraphTools } from "./tools/graph-tools.js";
import { registerSopTools, setSopToolContext } from "./tools/sop-tools.js";
import { remember as fleetRemember, recall as fleetRecall, memoryStats as fleetMemoryStats } from "./services/fleet-memory.js";
import {
  listActions,
  getAction,
  confirmAction,
  cancelAction,
  executeAction,
  refreshFromServiceNow,
  isServiceNowEnabled,
} from "./services/action-workflow.js";
import {
  createChangeRequest as snowCreateCR,
  createIncident as snowCreateIncident,
  attachFile as snowAttachFile,
  resolveIncident as snowResolveIncident,
  updateRecord as snowUpdateRecord,
  queryRecords as snowQueryRecords,
  resolveCallerSysId as snowResolveCallerSysId,
} from "./utils/servicenow-client.js";
import {
  listChats,
  getChat,
  createChat,
  deleteChat,
  updateTitle,
  updateStarred,
  updateLocked,
  isLocked,
  searchChats,
  updateMessage,
  replaceMessageContent,
  addMessage,
  replaceAllMessages,
  isHistoryEnabled,
} from "./services/chat-history.js";
import { initDb, query as dbQuery, isEnabled as dbEnabled, saveClusterSnapshot, loadClusterSnapshot, loadAllClusterSnapshots, deleteClusterSnapshot } from "./utils/db.js";
import { loadAll as loadClusterCreds, upsert as clusterCredsUpsert, remove as clusterCredsRemove, list as clusterCredsList, hasCredentials } from "./utils/cluster-credentials.js";
import { initCache, isEnabled as cacheReady } from "./utils/cache.js";
import { handleMetricsRequest } from "./services/metrics.js";
import { enforce as enforceRateLimit } from "./services/rate-limit.js";
import { startHealthCheckTask, getLatestHealthReport } from "./services/scheduler.js";
import { listFiringAlerts } from "./services/alertmanager.js";
import { initSafety, getSafetyMode } from "./services/safety.js";
import { redactIfEnabled } from "./services/redaction.js";
import { loadKubeconfig, registerMultiClusterTools } from "./services/multi-cluster.js";
import { handleAgentRoutes as handleAgentRegistryRoutes, loadAgents } from "./agents/registry.js";
import { handleAgentChannel, handleToolRegistration, handleToolResponse, invokeAgentTool, hasActiveChannel, getChannelStatus, pushEventToAgent, broadcastEvent } from "./services/agent-bridge.js";
import { handleAgentMcpRoutes } from "./agents/mcp-router.js";
import { withAgentContext, setCurrentAgent } from "./services/agent-context.js";
import { loadConfig } from "./utils/config.js";
import { validateCommand, getAccessLevel, isToolAllowed } from "./security/command-validator.js";
import { initComponents, isToolRegistrationEnabled, getComponentCatalog, getComponentSummary } from "./security/component-registry.js";
import { initTelemetry, shutdownTelemetry, startSpan, traceChatRequest, traceToolCall, getTelemetryStatus } from "./utils/telemetry-otel.js";
import { Readable } from "node:stream";
import { ocpGet, ocpPost, ocpPatch, ocpDelete, ocpFetch, withRemoteCluster, setRemoteCluster, clearRemoteCluster, setBridgeInvoker, enterRemoteClusterBridge, enterRemoteClusterDirect } from "./utils/openshift-client.js";
import { initPlatform, getPlatform } from "./platform/index.js";
import {
  connectServer as hubConnect,
  disconnectServer as hubDisconnect,
  reconnectServer as hubReconnect,
  listServers as hubListServers,
  getAllTools as hubGetAllTools,
  getToolCount as hubGetToolCount,
  loadAndReconnect as hubLoadAndReconnect,
  callTool as hubCallTool,
} from "./services/mcp-hub.js";
import { runOrchestrator } from "./services/mcp-orchestrator.js";
import {
  startProactiveMonitor,
  getInsights,
  getInsightsSummary,
  dismissInsight,
  analyzeInsight,
  analyzeAlert,
  isMonitorRunning,
} from "./services/proactive-agent.js";
import { executeFixCommand, fetchPodStatus } from "./services/fix-executor.js";
import {
  initKnowledgeBase,
  recordResolution,
  findSimilar as kbFindSimilar,
  rateResolution,
  getStats as kbGetStats,
  getAllEntries as kbGetAll,
  buildKBContext,
} from "./services/knowledge-base.js";
import {
  initLearningEngine,
  recordIncident as leRecordIncident,
  recordResolution as leRecordResolution,
  findSimilarIncidents,
  getTeamPlaybook,
  getIncidentStats,
  buildLearningContext,
  buildSignature as leBuildSignature,
  signatureForInsight,
} from "./services/learning-engine.js";
import {
  initAutomationRules,
  createRule,
  listRules,
  toggleRule,
  deleteRule,
  evaluateRules,
  executeRuleActions,
} from "./services/automation-rules.js";
import {
  runPredictiveAnalysis,
  getPredictions,
  getTrends,
} from "./services/predictive-intel.js";
import {
  runCorrelationAnalysis as runCorrelation,
  investigateCorrelation as investigateCorrelationById,
  getClusterSignalSummary as getSignalSummary,
} from "./services/cross-cluster-correlation.js";
import { trackCR, getCR, listCRs, getPendingCRs, updateCRStatus, syncCRFromServiceNow, syncAllPendingCRs, cleanupOldCRs, backfillFromAuditTrail, dismissCR, deleteCR } from "./services/cr-tracker.js";
import {
  getMetricsSummary,
  getTimeSeries,
  getTopIntents,
  getProviderBreakdown,
  getErrorBreakdown,
  getRecentEvents,
} from "./services/telemetry.js";
import {
  classifyCommand,
  preflightCheck,
  issueConfirmationToken,
  logAuditEvent,
  getAuditLog,
  getAuditSummary,
} from "./services/guardrails.js";
import {
  getUserPreferences,
  setUserPreferences,
  recordUserFact,
  getUserFacts,
  addTeamKnowledge,
  searchTeamKnowledge,
  getUserIdFromRequest,
} from "./services/persistent-memory.js";
import {
  createPlan,
  getPlan,
  listPlans,
  approvePlan,
  markStepStatus,
  rollbackPlan,
  renderPlanTag,
} from "./services/task-planner.js";
import {
  getIntegrationsConfig,
  setIntegrationsConfig,
  redactConfig,
  testConnection,
  notifyAll,
  queryPrometheus,
} from "./services/integrations.js";
import { getRecentTraces } from "./services/reasoning.js";
import { flags as featureFlags, snapshot as flagSnapshot } from "./services/feature-flags.js";

const silencedAlerts = new Map(); // key: "cluster|name|namespace"
let _liveState = null; // Local cluster only — never served for remote cluster requests
const _parseJobs = new Map();

/** caller: { name, can(permission) } for an authenticated /sse session; null for stdio. */
function createMcpServer(caller = null) {
  const server = new McpServer({
    name: "tcs-agentic-ai",
    version: "1.0.0",
    description:
      "TCS Agentic AI — Enterprise Intelligence Platform with MCP Hub, multi-server orchestration, diagnostics, ITSM integration, and automated remediation.",
  });

  initComponents();

  const toolGroups = [
    ["registerClusterTools",        registerClusterTools],
    ["registerNodeTools",           registerNodeTools],
    ["registerPodTools",            registerPodTools],
    ["registerNamespaceTools",      registerNamespaceTools],
    ["registerDiagnosticTools",     registerDiagnosticTools],
    ["registerServiceNowTools",     registerServiceNowTools],
    ["registerAnsibleTools",        registerAnsibleTools],
    ["registerEmergencyTools",      registerEmergencyTools],
    ["registerACMTools",            registerACMTools],
    ["registerDashboardTools",      registerDashboardTools],
    ["registerWorkloadTools",       registerWorkloadTools],
    ["registerHelmTools",           registerHelmTools],
    ["registerTektonTools",         registerTektonTools],
    ["registerKubeVirtTools",       registerKubeVirtTools],
    ["registerGpuTools",            registerGpuTools],
    ["registerOpsTwinTools",        registerOpsTwinTools],
    ["registerAccessTools",         registerAccessTools],
    ["registerGraphTools",          registerGraphTools],
    ["registerNetworkTools",        registerNetworkTools],
    ["registerGenericTools",        registerGenericTools],
    ["registerMustGatherTools",     registerMustGatherTools],
    ["registerMetricsTopTools",     registerMetricsTopTools],
    ["registerPrometheusTools",     registerPrometheusTools],
    ["registerOSSMTools",           registerOSSMTools],
    ["registerGitOpsTools",         registerGitOpsTools],
    ["registerSecurityTools",       registerSecurityTools],
    ["registerRecommendationTools", registerRecommendationTools],
    ["registerNotificationTools",   registerNotificationTools],
    ["registerVeleroTools",         registerVeleroTools],
    ["registerComplianceTools",     registerComplianceTools],
    ["registerDriftTools",          registerDriftTools],
    ["registerImpactTools",         registerImpactTools],
    ["registerOperatorDiagTools",   registerOperatorDiagTools],
    ["registerPolicyGenTools",      registerPolicyGenTools],
    ["registerSCCAdvisorTools",     registerSCCAdvisorTools],
    ["registerTimelineTools",       registerTimelineTools],
    ["registerUpgradeAdvisorTools", registerUpgradeAdvisorTools],
    ["registerBenchmarkTools",      registerBenchmarkTools],
    ["registerProvisioningTools",   registerProvisioningTools],
    ["registerPreflightTools",      registerPreflightTools],
    ["registerAppChangeWatcherTools", registerAppChangeWatcherTools],
    ["registerImageVulnScannerTools", registerImageVulnScannerTools],
    ["registerDeployFromDocTools",    registerDeployFromDocTools],
    ["registerContainerizeTools",     registerContainerizeTools],
  ];

  let registered = 0;
  let skipped = 0;
  for (const [name, fn] of toolGroups) {
    if (isToolRegistrationEnabled(name)) {
      fn(server);
      registered++;
    } else {
      skipped++;
    }
  }

  // Multi-cluster is always registered (not component-gated)
  registerMultiClusterTools(server);
  // SOP knowledge (read-only, role-checked, audited): tools/sop-tools.js.
  registerSopTools(server, caller);

  if (skipped > 0) {
    console.log(`[components] registered ${registered} tool groups, skipped ${skipped} (disabled)`);
  }

  return server;
}

// ---------------------------------------------------------------------------
// stdio transport — for local CLI / Claude Desktop usage
// ---------------------------------------------------------------------------
async function startStdio() {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("OpenShift MCP Server running on stdio");
}

// ---------------------------------------------------------------------------
// SSE transport — for running inside a Kubernetes pod
// Each client GET /sse opens a session; messages arrive via POST /message.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// /api/chats — persistent chat history backed by PostgreSQL.
// Returns 503 if the DB is not configured; the dashboard then falls back to
// browser localStorage.
// ---------------------------------------------------------------------------
const _connectedAgents = new Map();

/** Export a getter so other modules (e.g. chat-api) can look up agents. */
export function getConnectedAgents() {
  return _connectedAgents;
}

// Re-export bridge functions so other modules (e.g. chat-api) can invoke agent tools
export { invokeAgentTool, hasActiveChannel } from "./services/agent-bridge.js";

// Hub/Spoke federation — proxy API calls to spoke MCP servers for identical results
import { registerSpoke, unregisterSpoke, hasSpoke, getSpokeUrl, proxyToSpoke, proxyChatToSpoke, getSpokeStatus, updateSpokeHeartbeat, getAllSpokes, startSpokeMode, fedFetch } from "./services/spoke-proxy.js";
import { sameCluster, requestedCluster, clusterKey } from "./utils/cluster-id.js";
export { hasSpoke, getSpokeStatus, proxyChatToSpoke };

const MCP_MODE = (process.env.MCP_MODE || "hub").toLowerCase(); // hub | spoke | control | standalone

// Name under which the management cluster's own MCP server registers
// (deployed like any other cluster via ./deploy/mcp/deploy.sh — the ACM
// "local-cluster" pattern). Requests with ?cluster=local are routed to it
// through the same spoke pipeline as every other cluster when registered.
const HUB_AGENT_CLUSTER = process.env.HUB_AGENT_CLUSTER || "hub-cluster";
// Clusters the hub knows (connected agents plus the hub's own agent), for
// Settings → Security and its hourly self-check.
function securityKnownClusters() {
  const out = new Map();
  for (const [k, a] of _connectedAgents) out.set(String(k).toLowerCase(), { name: a.clusterName || k, platform: a.platform || null, status: a.status || null, lastHeartbeat: a.lastHeartbeat || null, source: a.source || null, version: a.mcpVersion || a.agentVersion || null });
  if (hasSpoke(HUB_AGENT_CLUSTER) && !out.has(HUB_AGENT_CLUSTER.toLowerCase())) out.set(HUB_AGENT_CLUSTER.toLowerCase(), { name: HUB_AGENT_CLUSTER, platform: "openshift", status: "live", source: "hub" });
  return [...out.values()];
}
// AI Intelligence views worked out live by each cluster's own agent (its
// proactive monitor and predictions). These go to that cluster, never the hub's list.
const LIVE_INTEL_RE = /^\/api\/intelligence\/(insights|predictions|dashboard)(\/|$)/;
/** True when this process watches the cluster the request is about. */
const servesOwnCluster = (c) => MCP_MODE === "spoke" || !c || c === "local" || String(c).toLowerCase() === HUB_AGENT_CLUSTER.toLowerCase();

// ── Fleet knowledge graph helpers (hub) ──
// The clusters whose graph the hub keeps: every registered agent, or this
// process's own cluster when no agent is registered.
function graphClusters() {
  const names = Object.keys(getAllSpokes() || {});
  return names.length ? names.map((name) => ({ name })) : [{ name: "local" }];
}
const _graphToken = () => process.env.HUB_API_TOKEN || process.env.MCP_API_TOKEN || "";
/** GET a cluster's graph endpoint: from its agent, or in this process for "local". */
async function graphAsk(cluster, pathAndQuery) {
  if (hasSpoke(cluster)) {
    const headers = { Accept: "application/json" };
    if (_graphToken()) headers.Authorization = `Bearer ${_graphToken()}`;
    const r = await fedFetch(new URL(pathAndQuery, getSpokeUrl(cluster)).toString(), { headers, signal: AbortSignal.timeout(60_000) })
      .catch((e) => { throw Object.assign(new Error(`${cluster} did not answer (${e.message})`), { status: 502 }); });
    if (r.status === 404) throw Object.assign(new Error(`The agent on ${cluster} is an older version: redeploy it for the knowledge graph`), { status: 502 });
    if (!r.ok) {
      const why = await r.json().then((j) => j?.error).catch(() => null);
      throw Object.assign(new Error(`${cluster} answered ${r.status}${why ? `: ${String(why).slice(0, 300)}` : ""}`), { status: 502 });
    }
    return r.json();
  }
  if (cluster !== "local") throw Object.assign(new Error(`${cluster} has no agent`), { status: 502 });
  const KG = await import("./services/knowledge-graph/index.js");
  const u = new URL(pathAndQuery, "http://x");
  if (u.pathname === "/api/graph/export") return (await KG.clusterGraph("local")).toJSON();
  if (u.pathname === "/api/graph/image-inside") return (await import("./services/image-sbom.js")).imageInside(u.searchParams.get("image"), { ns: u.searchParams.get("ns"), workload: u.searchParams.get("workload") });
  if (u.pathname === "/api/graph/packages") return (await import("./services/image-sbom.js")).packageUsage(String(u.searchParams.get("names") || "").split(",").filter(Boolean));
  const p = Object.fromEntries(u.searchParams);
  return KG.ask("local", u.pathname.replace("/api/graph/", ""), { ...p, verb: p.verb || "*", resource: p.resource || "*" });
}
/* ── Incident insights helpers: AI through the root cause engine, Problem records ── */
// Record key for a cluster: the hub's own cluster is "local"; on a spoke, "local" is the spoke's own name (see clusterKey).
const clusterKeyOf = (c) => clusterKey(c);
const problemAutoAfter = () => (String(process.env.PROBLEM_AUTO || "on").toLowerCase() === "off" ? null : Math.max(2, Number(process.env.PROBLEM_AUTO_AFTER) || 3));

/** Ask the cluster's root cause engine (Auto: private first, then Azure) for JSON. */
/** The engines the root cause engine would use for this incident, in order (PCI / restricted → private only). */
async function engineOrder(cluster, { restricted = false, severity = null } = {}) {
  const RCAE = await import("./services/rca-engine.js");
  const avail = await RCAE.availability();
  const pl = RCAE.plan(await RCAE.getSettings(cluster), { restricted, severity, avail });
  return { ...pl, avail };
}
/** Incident facts that decide which model may see the data. */
const engineCtx = (s) => ({ restricted: !!s?.rca?.engine?.restricted || /pci|restricted/i.test(String(s?.rca?.impactFacts?.dataClass || s?.dataClass || "")), severity: s?.severity || null });
/**
 * JSON from the root cause engine's models, following its rules: Auto = Private AI
 * Factory first, Azure OpenAI next (masked); PCI / restricted namespaces never leave
 * the network. `only` asks one engine. Returns { ...answer, engine, model } or null.
 */
async function engineJSON(cluster, { prompt, system, maxTokens = 700, restricted = false, severity = null, only = null }) {
  const RCAE = await import("./services/rca-engine.js");
  const { classifyJSON } = await import("./services/llm.js");
  const { redactString } = await import("./services/redaction.js");
  const pl = await engineOrder(cluster, { restricted, severity });
  let order = only ? pl.order.filter((e) => e === only) : pl.order;
  // Restricted data with no private model available: no AI rather than an outside one.
  if (!order.length && (pl.restricted || only)) return null;
  if (!order.length) order = [null];
  for (const eng of order) {
    const o = eng ? await RCAE.optsFor(eng) : { tier: "deep" };
    if (!o) continue;
    try {
      const r = await Promise.race([
        classifyJSON({ prompt: eng === "azure" ? RCAE.maskForExternal(prompt, redactString) : prompt, system, maxTokens, ...o }),
        new Promise((_, j) => setTimeout(() => j(new Error("timed out")), 60_000)),
      ]);
      if (r) return { ...r, engine: eng || "default", model: eng ? pl.avail?.[eng]?.model || null : null };
    } catch { /* next engine */ }
  }
  return null;
}
async function incidentNarrative(s, rec, deps) {
  const INS = await import("./services/incident-insights.js");
  const r = await engineJSON(s.cluster, { ...engineCtx(s),
    prompt: INS.narrativePrompt(s, rec, deps),
    system: "You are a senior SRE. Use ONLY the evidence and history given; cite evidence ids like [E1]. Never invent changes, metrics or names. Output JSON only.",
  });
  if (!r) throw new Error("No AI model answered");
  const ids = new Set((s.rca?.evidenceItems || []).map((e) => e.id));
  const badRef = (t) => (String(t || "").match(/\[([A-Z]\d{1,3})\]/g) || []).some((x) => !ids.has(x.slice(1, -1)));
  return { timeline: badRef(r.timeline) ? null : r.timeline || null, whyRecurring: r.whyRecurring || null,
    permanentFix: r.permanentFix && !badRef(r.permanentFix.detail) ? r.permanentFix : null, confidence: r.confidence || null, engine: r.engine, at: new Date().toISOString() };
}
async function incidentAsk(s, question) {
  const { checkAnswer, removeUnverified } = await import("./services/answer-grounding.js");
  const items = s.rca?.evidenceItems || [];
  const ctx = `Incident: ${s.title} (${s.namespace}/${s.target}). Root cause: ${s.rca?.rootCause || "unknown"}. Fix: ${s.remediation?.command || "none"}.
History: ${(s.insightsAI?.whyRecurring) || "n/a"}
EVIDENCE:
${items.map((e) => `[${e.id}] ${e.text}`).join("\n") || "(none)"}`;
  const r = await engineJSON(s.cluster, { ...engineCtx(s),
    prompt: `${ctx}\n\nQuestion: ${question}\n\nAnswer ONLY from the evidence above, citing ids. If the evidence does not answer it, say what is missing and how to check it. Respond with JSON {"answer": "2-5 sentences"}.`,
    system: "You answer questions about one incident using only its evidence. Output JSON only.", maxTokens: 500,
  });
  if (!r?.answer) throw Object.assign(new Error("No AI model answered"), { status: 503 });
  const chk = checkAnswer(r.answer, items.map((e) => ({ label: e.id, text: `${e.id} ${e.text}`.toLowerCase() })), { minCorpus: 40 });
  return { answer: removeUnverified(r.answer, chk.unverified || []), engine: r.engine, verified: chk.verified ?? null, checked: chk.checked ?? null, removed: (chk.unverified || []).slice(0, 5) };
}
/** Raise (or find) the ServiceNow Problem record for a recurring problem. */
async function raiseProblem(cluster, p, { by = "system" } = {}) {
  const { kvStore } = await import("./utils/kv-store.js");
  const probs = (await kvStore.get("problem_records").catch(() => null)) || {};
  const key = `${clusterKeyOf(cluster)}|${p.key}`;
  if (probs[key]?.number) return { ...probs[key], existing: true };
  if (!process.env.SERVICENOW_INSTANCE) throw Object.assign(new Error("ServiceNow is not configured"), { status: 409 });
  const SN = await import("./utils/servicenow-client.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  const last = p.sessionId ? await ORCH.getIncidentSession(p.sessionId) : null;
  const fixes = Object.entries(p.fixes || {}).map(([f, n]) => `${f} ×${n}`).join(", ") || "none";
  const out = await SN.createProblem({
    shortDescription: `[Recurring ${p.count}×] ${p.title} — TCS Agentic AI`,
    description: `This problem came back ${p.count} times in the last 30 days on ${cluster === "local" ? "the hub cluster" : cluster} (${p.namespace}/${p.target}).\nTime lost: ${Math.round(p.timeLostMin / 6) / 10} h. Fixes tried: ${fixes}.\nWhy it comes back (AI): ${p.why || last?.recurrenceWhy || "not analysed yet"}.\nPermanent fix suggested: ${last?.insightsAI?.permanentFix ? `${last.insightsAI.permanentFix.title} — ${last.insightsAI.permanentFix.detail}` : "see the incident insights"}.\nLatest root cause: ${last?.rca?.rootCause || "—"}`,
    correlationId: `tcs-ai-problem:${key}`,
  });
  const rec = { number: out?.result?.number || null, sysId: out?.result?.sys_id || null, at: new Date().toISOString(), by, count: p.count };
  probs[key] = rec;
  await kvStore.set("problem_records", probs);
  logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Problem record ${rec.number || ""} raised for recurring ${p.title}`, details: { cluster, key: p.key, count: p.count }, username: by, source: "ai-operations" }).catch(() => {});
  return rec;
}
async function weekStats(cluster) {
  const ORCH = await import("./services/incident-orchestrator.js");
  const wk = Date.now() - 7 * 86400000;
  const list = (await ORCH.allSessionsOf(cluster)).filter((x) => Date.parse(x.detectedAt || 0) >= wk);
  const mt = list.filter((x) => x.resolvedAt).map((x) => (Date.parse(x.resolvedAt) - Date.parse(x.detectedAt)) / 60000).sort((a, b) => a - b);
  return { incidents: list.length, autoFixed: list.filter((x) => x.autoApproved && x.verification?.ok).length, cleared: list.filter((x) => x.selfHealed).length, mttrMin: mt.length ? Math.round(mt[Math.floor(mt.length / 2)]) : null };
}
/* ── Investigation: step-by-step checks, capacity, options, conclusion ── */
async function runInvestigation(s) {
  const t0 = Date.now();
  const IV = await import("./services/investigation.js");
  const INS = await import("./services/incident-insights.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  const kc = sameCluster(s.cluster, "local") ? "local" : s.cluster;
  const rec = INS.recurrence(await ORCH.allSessionsOf(s.cluster), s, { sameCluster });
  void kc;
  // Read in parallel: dependencies (graph, cached), fresh memory use (Prometheus), the SOP plan.
  const [dep, live, plan0] = await Promise.all([
    s.namespace && s.target ? dependsCached(s.cluster, s.namespace, s.target).catch((e) => ({ error: e.message })) : null,
    s.namespace && s.target ? Promise.race([ORCH.sizingCheck({ cluster: s.cluster, namespace: s.namespace, workload: s.target, container: s.remediation?.container || null }).catch((e) => ({ measured: { error: e.message } })), new Promise((r) => setTimeout(() => r({ measured: { error: "timed out" } }), 25_000))]) : null,
    s.sopPlan ? s.sopPlan : sopPlanFor(s, { ai: false }).catch(() => null),
  ]);
  const elsewhere = dep?.image ? await imageAcrossFleet(s, dep.image).catch(() => null) : null;
  const facts = await inCluster(s.cluster, () => IV.gatherFacts(s, { get: ocpGet, depends: async () => (dep?.pending ? null : dep), elsewhere: async () => elsewhere, usage: async () => live, recurrence: rec }));
  if (!facts) throw Object.assign(new Error("The cluster is not reachable"), { status: 502 });
  const inv = IV.investigate(facts);
  inv.history = rec;
  const knowledge = IV.knowledgeOf(plan0);
  let conclusion = null, by = "rules";
  try {
    const r = await engineJSON(s.cluster, { ...engineCtx(s), prompt: IV.conclusionPrompt(s, inv, knowledge), system: "You are a senior SRE concluding an investigation. Use only the checks and the SOP passages given; cite evidence ids and SOP sections already shown. No new facts. Output JSON only.", maxTokens: 400 });
    const ids = new Set((s.rca?.evidenceItems || []).map((e) => e.id));
    const refs = new Set((knowledge?.steps || []).map((x) => x.ref.toLowerCase()));
    const text = String(r?.conclusion || "");
    const badEv = (text.match(/\[([A-Z]\d{1,3})\]/g) || []).some((x) => !ids.has(x.slice(1, -1)));
    const badSop = (text.match(/\[([A-Za-z][\w.-]*-\d[\w.-]* §[\d.]+)\]/g) || []).some((x) => !refs.has(x.slice(1, -1).toLowerCase()));
    if (text && !badEv && !badSop) { conclusion = text; by = r.engine; }
  } catch { /* plain conclusion below */ }
  const out = { ...inv, history: undefined, conclusion: conclusion || IV.plainConclusion(s, inv), conclusionBy: by,
    // The fix's confidence (documented · proven · applies · dry run · reversible) when there is a plan; else the root cause's.
    confidence: knowledge?.confidence ?? s.rca?.confidenceScore ?? null, rootCauseConfidence: s.rca?.confidenceScore ?? null,
    knowledge, reasoning: IV.reasoningOf(s, inv, knowledge),
    usage: { measured: facts.usage?.peakMi != null, why: facts.usageWhy || null, nowMi: facts.usageNowMi ?? null },
    graph: dep?.pending ? "building" : dep?.error ? dep.error : "ok",
    at: new Date().toISOString(), ms: Date.now() - t0 };
  await ORCH.saveInsights(s.id, { investigation: out });
  return out;
}
function investigationMd(s, v) {
  const L = [`# Investigation — ${s.title}`, "", `${s.incidentNumber || s.id} · ${s.cluster} · ${s.namespace}/${s.target} · ${v.at}`, "", "## Checks"];
  for (const x of v.steps) L.push(`${x.n}. **${x.title}** — ${x.status.replace("_", " ")}: ${x.detail}${x.evidence?.length ? ` [${x.evidence.join(", ")}]` : ""}`);
  L.push("", "## Capacity after the fix", ...v.capacity.map((c) => `- ${c.name}: ${c.text}`), "", "## Options");
  for (const o of v.options) L.push(`- **${o.id} · ${o.title}**${o.recommended ? " (recommended)" : ""}${o.label ? ` — ${o.label}` : ""}: ${o.sub}${o.command ? `\n  \`${o.command}\`` : ""}`);
  if (v.reasoning?.length) L.push("", "## How the conclusion was reached", ...v.reasoning.map((r, i) => `${i + 1}. **${r.stage}** — ${r.text}${r.refs?.length ? ` [${r.refs.join(", ")}]` : ""}`));
  if (v.knowledge?.docs?.length) {
    L.push("", "## Knowledge used");
    for (const d of v.knowledge.docs) L.push(`- **${d.docId}** ${d.title} (${d.kind}${d.owner ? `, owner ${d.owner}` : ""}) — ${d.sections.join(", ")}${d.why?.length ? ` · ${d.why.join(", ")}` : ""}${d.url ? ` · ${d.url}` : ""}`);
  }
  L.push("", "## What would change this conclusion", ...v.changeMind.map((c) => `- ${c}`), "", `## Conclusion${v.confidence != null ? ` (confidence ${v.confidence})` : ""}`, v.conclusion, "", `_Conclusion by ${v.conclusionBy}; checks are queries to the cluster; documents from the SOP library._`);
  return L.join("\n");
}

/* ── Image across the fleet, package search ── */
async function fleetPackageUsage(names) {
  const out = { clusters: [], totals: {} };
  for (const n of names) out.totals[n] = { images: new Set(), workloads: 0 };
  for (const c of graphClusters()) {
    try {
      const r = await graphAsk(c.name, `/api/graph/packages?names=${encodeURIComponent(names.join(","))}`);
      if (!r?.available) continue;
      out.clusters.push(c.name);
      for (const [k, v] of Object.entries(r.hits || {})) { for (const i of v.images) out.totals[k].images.add(`${c.name}|${i}`); out.totals[k].workloads += v.workloads.length; }
    } catch { /* that cluster's agent is not reachable */ }
  }
  for (const k of Object.keys(out.totals)) out.totals[k] = { images: out.totals[k].images.size, workloads: out.totals[k].workloads, list: [...out.totals[k].images].slice(0, 30).map((x) => { const [cl, ...r] = x.split("|"); return { cluster: cl, image: r.join("|") }; }) };
  return out;
}
async function imageAcrossFleet(s, image) {
  if (!image) return { image: null, rows: [], note: "The workload's image is not in the knowledge graph yet" };
  const ORCH = await import("./services/incident-orchestrator.js");
  const repo = image.split("@")[0].replace(/:[^/]+$/, "");
  const rows = [];
  for (const c of graphClusters()) {
    try {
      const r = await graphAsk(c.name, `/api/graph/image-usage?repo=${encodeURIComponent(repo)}`);
      const oom = (await ORCH.allSessionsOf(c.name)).filter((x) => x.rule === "oomKilled" && Date.now() - Date.parse(x.detectedAt) < 30 * 86400000 && !x.archived);
      for (const u of r?.usage || []) {
        const n = oom.filter((x) => x.namespace === u.ns && x.target === u.workload).length;
        let peakMi = null;
        try {
          const PR = await import("./services/prometheus.js");
          const v = await inCluster(c.name, () => PR.promQuery(`max_over_time(max(container_memory_working_set_bytes{namespace="${u.ns}",pod=~"${u.workload}-.*",container!="",container!="POD"})[7d:5m])`));
          const x = Number(v?.[0]?.value?.[1]); if (Number.isFinite(x)) peakMi = Math.round(x / 1048576);
        } catch { /* no metrics */ }
        rows.push({ ...u, cluster: c.name, oom30d: n, peakMi, current: sameCluster(c.name, s.cluster) && u.ns === s.namespace && u.workload === s.target });
      }
    } catch { /* agent not reachable */ }
  }
  // The insight: the same image healthy elsewhere with a higher limit.
  const parse = (v) => { const m = String(v || "").match(/^(\d+(?:\.\d+)?)(Mi|Gi|M|G)?$/); return m ? Math.round(Number(m[1]) * (/G/.test(m[2] || "") ? 1024 : 1)) : null; };
  const cur = rows.find((r) => r.current);
  const good = rows.filter((r) => !r.current && r.oom30d === 0 && r.ready === r.pods && parse(r.memLimit) && (!cur || parse(r.memLimit) > (parse(cur.memLimit) || 0)))
    .sort((a, b) => (a.tag === cur?.tag ? -1 : 0) - (b.tag === cur?.tag ? -1 : 0) || parse(a.memLimit) - parse(b.memLimit))[0];
  const insight = cur && good && s.rule === "oomKilled"
    ? { text: `The same image${good.tag === cur.tag ? "" : ` (tag ${good.tag})`} runs without OOM on ${good.cluster} (${good.ns}/${good.workload}) with a ${good.memLimit} limit${good.peakMi ? ` (peak ${good.peakMi} Mi)` : ""}. Here it runs at ${cur.memLimit || "no limit"} and keeps being killed — the limit, not the code, is the problem.`, limit: good.memLimit, from: `${good.cluster} ${good.ns}/${good.workload}` }
    : null;
  return { image, repo, rows: rows.sort((a, b) => Number(b.current) - Number(a.current)), insight };
}

/* ── Autonomy helpers ── */
const inCluster = (c, fn) => withClusterContext(new URL(`http://hub/?cluster=${encodeURIComponent(c || "local")}`), fn);

/** Try the proposed fix on the Ops Twin copy of the incident's cluster. */
async function simulateIncidentFix(s) {
  const OT = await import("./services/ops-twin.js");
  const FS = await import("./services/fix-simulation.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  const AR = await import("./services/auto-remediation.js");
  const key = clusterKeyOf(s.cluster);
  const twin = await inCluster(s.cluster, () => OT.snapshot(key, { fresh: true }));
  if (!twin) throw Object.assign(new Error("The cluster is not reachable for a simulation"), { status: 502 });
  const all = await ORCH.allSessionsOf(s.cluster);
  const verifiedSimilar = all.filter((x) => x.id !== s.id && x.remediation?.action && x.remediation.action === s.remediation?.action && x.verification?.ok).length;
  const pol = await AR.getPolicy(s.cluster).catch(() => null);
  const out = FS.simulateFix(twin, s, { verifiedSimilar, tier: s.rca?.impactFacts?.tier || null, prod: new RegExp(process.env.OPS_TWIN_PROD_PATTERN || "prod", "i").test(String(s.cluster)), freeze: !!(pol && AR.inFreeze(pol.windows?.freezes || [])) });
  await ORCH.saveInsights(s.id, { simulation: out });
  ORCH.logAgent(s, "TCS Agentic AI", "Ops Twin", `simulate: ${s.remediation?.command || "fix"}`, `${out.verdict} · risk ${out.risk?.score ?? "—"}`);
  return out;
}

/** Service levels for a cluster: saved definitions (or suggested ones), measured. */
async function sloStatus(cluster) {
  const SLO = await import("./services/slo.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  const { kvStore } = await import("./utils/kv-store.js");
  const saved = ((await kvStore.get("slo_defs").catch(() => null)) || {})[clusterKeyOf(cluster)];
  const sessions = await ORCH.allSessionsOf(cluster);
  const defs = saved?.length ? saved : SLO.suggestDefinitions(sessions);
  const now = Date.now();
  const out = [];
  for (const d of defs) {
    let measured = null;
    if (d.query) {
      try {
        const PR = await import("./services/prometheus.js");
        const v = async (q) => Number((await inCluster(cluster, () => PR.promQuery(q)))?.[0]?.value?.[1]);
        const b30 = await v(`avg_over_time((${d.query})[30d:1h])`), b1 = await v(`avg_over_time((${d.query})[1h:5m])`);
        if (Number.isFinite(b30)) measured = { badFraction30d: b30, badFraction1h: Number.isFinite(b1) ? b1 : 0, source: "prometheus" };
      } catch { /* fall back to incidents */ }
    }
    if (!measured) {
      const m30 = SLO.badMinutes(sessions, d.namespace, now - 30 * 86400000, now), m1 = SLO.badMinutes(sessions, d.namespace, now - 3600000, now);
      measured = { badFraction30d: m30 / (30 * 24 * 60), badFraction1h: m1 / 60, source: "incidents" };
    }
    out.push(SLO.evaluate(d, measured));
  }
  const rank = { crit: 0, warn: 1, ok: 2 };
  return { cluster, saved: !!saved?.length, services: out.sort((a, b) => rank[a.status] - rank[b.status] || b.burn - a.burn), fastBurn: SLO.FAST_BURN, slowBurn: SLO.SLOW_BURN };
}

/** Every few minutes: a service burning its budget fast makes its open incident SEV-1 (war room opens). */
/* ── SOP library + RAG: fixes grounded in your own SOPs and architecture documents ── */
async function sopEmbedFn() {
  const E = await import("./services/private-ai/embeddings.js");
  if (!E.embeddingsConfigured()) return null;
  const fn = (texts) => E.embedMany(texts);
  fn.model = E.embeddingModel()?.model || E.embeddingModel()?.name || "embeddings";
  return fn;
}
/** Optional re-ranker on the Private AI Factory (vLLM / TEI / Cohere-style /rerank). */
function sopRerankFn() {
  const url = process.env.PRIVATE_AI_RERANK_URL;
  if (!url) return null;
  return async (query, documents) => {
    const r = await fetch(`${url.replace(/\/$/, "")}/v1/rerank`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: process.env.PRIVATE_AI_RERANK_MODEL || "BAAI/bge-reranker-v2-m3", query, documents }), signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`re-ranker ${r.status}`);
    const j = await r.json();
    const out = new Array(documents.length).fill(0);
    for (const x of j.results || j.data || []) out[x.index] = Number(x.relevance_score ?? x.score ?? 0);
    const mx = Math.max(...out, 1e-9);
    return out.map((v) => v / mx);
  };
}
const _ocpVersion = new Map();
async function clusterVersionOf(cluster) {
  const k = clusterKeyOf(cluster), hit = _ocpVersion.get(k);
  if (hit && Date.now() - hit.at < 600_000) return hit.v;
  const cv = await inCluster(cluster, () => ocpGet("/apis/config.openshift.io/v1/clusterversions/version").catch(() => null)).catch(() => null);
  const v = cv?.status?.desired?.version || (cv?.status?.history || []).find((h) => h.state === "Completed")?.version || null;
  _ocpVersion.set(k, { at: Date.now(), v });
  return v;
}
/** Plan the fix for one incident from the SOP library (RAG), save it on the incident. */
async function sopPlanFor(s, { ai = true } = {}) {
  const LIB = await import("./services/sop-library.js");
  const RAG = await import("./services/sop-rag.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  const SIG = await import("./services/sop-signatures.js");
  const LP = await import("./services/log-patterns.js");
  // SOPs with their active log signatures; the incident's new / surging log templates.
  const docs = await SIG.withSignatures(await LIB.listDocuments());
  const templates = (s.rca?.logPatterns?.changed || []).filter((t) => t.status === "new" || t.status === "surging");
  const common = templates.length ? await LP.commonTemplates(s.cluster).catch(() => new Set()) : new Set();
  const version = await clusterVersionOf(s.cluster).catch(() => null);
  const deps = s.namespace && s.target ? await dependsCached(s.cluster, s.namespace, s.target).catch(() => null) : null;
  const graphNames = [...(deps?.callers || []).map((c) => c.name), ...(deps?.calls || []).map((c) => c.name || c.workload), deps?.workload?.name].filter(Boolean);
  const r = await RAG.retrieve(s, { docs, vectors: await LIB.vectorsOf(), embed: await sopEmbedFn(), rerank: sopRerankFn(), graph: { names: graphNames }, cluster: s.cluster, version, templates, common });
  if (r.match?.template?.exact && r.match.sop) await SIG.recordMatch(r.match.sop, r.match.template.signatureId, s.incidentNumber || s.id).catch(() => {});
  const proven = RAG.provenOf(s, await ORCH.listSessions({}), sameCluster);
  let workloadExists = null;
  const plural = { deployment: "deployments", statefulset: "statefulsets", daemonset: "daemonsets" }[String(s.remediation?.workloadKind || "deployment").toLowerCase()];
  if (s.namespace && s.target && plural) workloadExists = await inCluster(s.cluster, () => ocpGet(`/apis/apps/v1/namespaces/${s.namespace}/${plural}/${s.target}`).then(() => true).catch((e) => (/404|not found/i.test(e?.message || "") ? false : null))).catch(() => null);
  // The plan from the root cause engine's models. Auto: Private AI Factory writes it; with
  // "second opinion" on, Azure OpenAI (masked passages) writes one too and they are compared.
  // PCI / restricted namespaces: Private AI Factory only.
  let aiPlan = null, engine = null, model = null, second = null, guard = null;
  // Confidential documents never go to an outside model: the plan is then Private AI only.
  const conf = r.hits.filter((h) => h.level === "confidential").map((h) => h.docId);
  const ctx = { ...engineCtx(s), ...(conf.length ? { restricted: true } : {}) };
  if (ai && r.hits.length) {
    const ord = await engineOrder(s.cluster, ctx).catch(() => ({ order: [] }));
    const ask = (only) => engineJSON(s.cluster, { ...ctx, only, prompt: RAG.planPrompt(s, r.hits), system: "You are a senior SRE writing a fix plan from the organisation's own SOPs. Cite only the documents given. Never invent commands. Output JSON only.", maxTokens: 600 }).catch(() => null);
    const [first, other] = await Promise.all([ask(ord.order?.[0] || null), ord.secondOpinion && ord.order?.[1] ? ask(ord.order[1]) : null]);
    let p1 = RAG.validateAiPlan(first, r.hits), p2 = RAG.validateAiPlan(other, r.hits);
    // Output check failed: possible prompt injection through a document. The AI plan is dropped.
    const rej = [p1, p2].filter((x) => x?.rejected);
    if (rej.length) {
      guard = { rejected: true, why: [...new Set(rej.flatMap((x) => x.why))], docs: [...new Set(r.hits.map((h) => h.docId))].slice(0, 6) };
      logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `AI fix plan for ${s.incidentNumber || s.id} rejected by the output check`, details: guard, username: "system", source: "sop-library" }).catch(() => {});
      if (p1?.rejected) p1 = null;
      if (p2?.rejected) p2 = null;
    }
    if (p1) { aiPlan = p1; engine = first.engine; model = first.model; }
    else if (p2) { aiPlan = p2; engine = other.engine; model = other.model; }
    if (p1 && p2) { const c = RAG.comparePlans(p1, p2); second = { engine: other.engine, model: other.model, ...c, summary: p2.summary }; }
  }
  const plan = { ...RAG.planFix(s, { hits: r.hits, docs, proven, workloadExists, version, ai: aiPlan }), retrieval: { method: r.method, considered: r.considered, query: r.query.slice(0, 200), match: r.match, requeried: !!r.requeried, signals: r.signals || [] },
    engine: aiPlan ? engine : "SOP", model, secondOpinion: second, restricted: ctx.restricted, confidential: conf.length ? conf : undefined, guard, library: LIB.libraryVersion() };
  if (second && !second.agrees) { plan.confidence.penalties.push({ points: 5, why: `${second.engine === "azure" ? "Azure OpenAI" : "the second model"} planned it differently` }); plan.confidence.total = Math.max(0, plan.confidence.total - 5); }
  await ORCH.saveInsights(s.id, { sopPlan: plan });
  return plan;
}
/** A verified fix that no SOP covered → a draft SOP for its owner to approve. */
async function sopDraftsFromFixes() {
  const LIB = await import("./services/sop-library.js");
  const RAG = await import("./services/sop-rag.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  const week = Date.now() - 7 * 86400000;
  const due = (await ORCH.listSessions({})).filter((x) => x.verification?.ok && !x.selfHealed && !x.sopDrafted && x.remediation?.command && Date.parse(x.resolvedAt || 0) > week && !(x.sopPlan?.checks?.documented?.ok)).slice(0, 3);
  for (const x of due) {
    const md = RAG.draftFromFix(x);
    const doc = LIB.parseDocument({ name: `${x.id}.md`, text: md, source: "drafted", sourceRef: { sessionId: x.id, incident: x.incidentNumber || null } });
    if (!(await LIB.getDocument(doc.id))) await LIB.saveDocument({ ...doc, raw: md }, { embed: await sopEmbedFn() });
    await ORCH.saveInsights(x.id, { sopDrafted: true });
  }
}
/** Who is reading SOPs, for document access control (sop-guard canRead). */
function sopReader(req) {
  const name = req?.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
  return { name, role: getUserRole(name), admin: checkPermission(req, "manage"), namespaces: getUserNamespaces(name), groups: req?.user?.groups || [] };
}
// SOP tools for MCP clients and AI Chat: how they find incidents, plan, and audit.
setSopToolContext({
  findIncident: async (key) => {
    const ORCH = await import("./services/incident-orchestrator.js");
    return (await ORCH.getIncidentSession(key).catch(() => null)) || (await ORCH.listSessions({})).find((x) => x.incidentNumber === key || x.id === key) || null;
  },
  planFor: (s) => sopPlanFor(s, { ai: false }),
  embed: () => sopEmbedFn(),
  rerank: () => sopRerankFn(),
  consoleUrl: (s) => `${(process.env.PUBLIC_BASE_URL || process.env.CONSOLE_URL || "").replace(/\/$/, "")}/?intel=incident&session=${encodeURIComponent(s.id)}`,
  audit: (e) => logAuditTrailEvent({ type: "action_taken", severity: e.denied ? "warning" : "info", title: `MCP ${e.tool}${e.ok ? "" : e.denied ? " denied" : " failed"}${e.returned?.length ? ` → ${e.returned.slice(0, 4).join(", ")}` : ""}`,
    details: { tool: e.tool, args: e.args ? JSON.stringify(e.args).slice(0, 400) : null, returned: e.returned || [], ms: e.ms ?? null, error: e.error || null }, username: e.by, source: "mcp-sop" }).catch(() => {}),
});
/** Retrieval quality test over the SOP library: sample + admin + learned cases. Kept: last 30 runs. */
let _sopQualityRunning = null, _sopQualityTried = 0;
async function sopQualityRun({ by = "schedule" } = {}) {
  if (_sopQualityRunning) return _sopQualityRunning;
  _sopQualityTried = Date.now();
  _sopQualityRunning = (async () => {
    const LIB = await import("./services/sop-library.js");
    const EV = await import("./services/rag-eval.js");
    const ORCH = await import("./services/incident-orchestrator.js");
    const { readFile } = await import("node:fs/promises");
    const sample = JSON.parse(await readFile(new URL("./services/rag-sample-cases.json", import.meta.url), "utf8").catch(() => '{"cases":[]}')).cases || [];
    const docs = await LIB.listDocuments();
    const { cases, counts } = EV.assembleCases({ docs, sample, admin: await LIB.getEval("cases", []), sessions: await ORCH.listSessions({}) });
    if (!cases.length) return { at: new Date().toISOString(), empty: true, counts };
    const r = await EV.runEval(cases, { docs, vectors: await LIB.vectorsOf(), embed: await sopEmbedFn(), rerank: sopRerankFn() }, { cluster: "local" });
    const run = { ...r, by, counts, library: { version: LIB.libraryVersion(), docs: docs.filter((d) => d.status !== "draft").length, sops: docs.filter((d) => d.kind === "sop" && d.status !== "draft").length } };
    const runs = (await LIB.getEval("runs", [])) || [];
    await LIB.setEval("runs", [...runs.map((x) => ({ ...x, results: undefined })), run].slice(-30));
    return run;
  })().finally(() => { _sopQualityRunning = null; });
  return _sopQualityRunning;
}
/**
 * SOP updates learned from incidents: a verified fix the SOP lacks, an SOP fix that
 * was rolled back, or a fix that kept being set back by Git. Proposed, never applied
 * on its own: the owner approves (uploaded SOPs are updated; Git ones get the new .md).
 */
async function sopUpdatesFromIncidents() {
  const LIB = await import("./services/sop-library.js");
  const RAG = await import("./services/sop-rag.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  const twoWeeks = Date.now() - 14 * 86400000;
  const list = (await LIB.getEval("proposals", [])) || [];
  const due = (await ORCH.listSessions({})).filter((x) => !x.sopUpdateChecked && x.sopPlan?.checks?.documented?.ok && Date.parse(x.detectedAt || 0) > twoWeeks
    && (x.resolvedAt || ["rolled_back", "failed", "closed"].includes(x.state) || (x.rca?.hypotheses || []).some((h) => h.id === "setback" && h.status === "confirmed"))).slice(0, 5);
  let added = 0;
  for (const x of due) {
    const docId = (x.sopPlan.sources || []).find((y) => y.kind === "sop")?.docId;
    const doc = docId ? await LIB.getDocument(docId) : null;
    const p = RAG.sopUpdateFor(x, doc);
    // Verified fix: the incident's new log templates are proposed as signatures of the SOP (a person approves).
    if (doc && x.resolvedAt && !["rolled_back", "failed"].includes(x.state) && (x.rca?.logPatterns?.changed || []).some((t) => t.status === "new")) {
      try {
        const SIG = await import("./services/sop-signatures.js");
        const LP = await import("./services/log-patterns.js");
        const got = await SIG.propose(doc, x.rca.logPatterns.changed, { incident: x.incidentNumber || x.id, common: await LP.commonTemplates(x.cluster) });
        if (got.length) logAuditTrailEvent({ type: "action_taken", severity: "info", title: `${got.length} log signature(s) proposed for SOP ${docId} from ${x.incidentNumber || x.id}`, details: { templates: got.map((g) => g.template) }, username: "system", source: "sop-library" });
      } catch (e) { console.error("[sop-signatures]", e.message); }
    }
    if (p && !list.some((y) => y.key === p.key && y.status === "proposed")) {
      list.push({ ...p, id: `upd-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, status: "proposed", at: new Date().toISOString(), source: doc.source });
      added++;
      logAuditTrailEvent({ type: "action_taken", severity: "info", title: `SOP update proposed for ${docId} from ${p.incident}`, details: { reasons: p.reasons }, username: "system", source: "sop-library" }).catch(() => {});
    }
    if (x.resolvedAt || ["rolled_back", "failed", "closed"].includes(x.state)) await ORCH.saveInsights(x.id, { sopUpdateChecked: true });
  }
  if (added) await LIB.setEval("proposals", list.slice(-200));
  return added;
}
const _sopDrift = new Map(); // "docId|cluster" → drift result
async function sopSyncAll() {
  const LIB = await import("./services/sop-library.js");
  for (const src of (await LIB.listSources()).filter((x) => x.enabled !== false)) await LIB.syncSource(src, { embed: await sopEmbedFn() }).catch((e) => console.error(`[sop] ${src.id}: ${e.message}`));
}

const _dashOwners = new Map(), _dashCap = new Map();
const GiB_ = 1073741824;
/* ── Page speed: shared caches for the AI Intelligence views ── */
const _detectCache = new Map(), _detectInflight = new Map();
const _forecastWarming = new Set();
const _dependsCache = new Map(); // "cluster|ns|name" → { at, data }
/** Knowledge-graph dependencies, cached 5 min and never waited on for more than 6 s. */
async function dependsCached(cluster, ns, name) {
  const key = `${clusterKeyOf(cluster)}|${ns}|${name}`;
  const hit = _dependsCache.get(key);
  if (hit && Date.now() - hit.at < 300_000) return hit.data;
  const kc = sameCluster(cluster, "local") ? "local" : cluster;
  const run = graphAsk(kc, `/api/graph/depends?ns=${encodeURIComponent(ns)}&name=${encodeURIComponent(name)}`)
    .then((d) => { _dependsCache.set(key, { at: Date.now(), data: d }); return d; })
    .catch((e) => ({ error: e.message }));
  return Promise.race([run, new Promise((r) => setTimeout(() => r({ pending: true, error: "Building this cluster's knowledge graph — it refreshes here by itself" }), 6000))]);
}
/** An incident for the lists (Needs you, All incidents): without what only the incident page shows. */
function lightSession(s) {
  const { agentLog, warroom, insightsAI, ...rest } = s;
  const out = { ...rest };
  if (s.investigation) { const { steps, capacity, ...inv } = s.investigation; out.investigation = inv; }
  if (s.rca?.trend?.memorySeries) out.rca = { ...s.rca, trend: { ...s.rca.trend, memorySeries: undefined } };
  return out;
}

/* ── Prevent → Coming up: predictions for one cluster (measured on the cluster, correlated on the hub) ── */
const _forecastCache = new Map(); // cluster → { at, data }
const FORECAST_TTL = () => Number(process.env.FORECAST_CACHE_MS) || 180_000;
async function forecastState(cluster) {
  const { kvStore } = await import("./utils/kv-store.js");
  const all = (await kvStore.get("forecast_state").catch(() => null)) || {};
  const k = clusterKeyOf(cluster);
  return { all, k, st: all[k] || { snoozed: {}, dismissed: {}, prevented: {}, issued: {}, notified: {} }, save: async (st) => { all[k] = st; await kvStore.set("forecast_state", all); } };
}
async function forecastFor(cluster, { fresh = false } = {}) {
  const key = clusterKeyOf(cluster);
  const hit = _forecastCache.get(key);
  if (!fresh && hit) {
    // Stale-while-revalidate: answer with the last measurement, refresh behind it.
    if (Date.now() - hit.at >= FORECAST_TTL() && !_forecastWarming.has(key)) { _forecastWarming.add(key); forecastFor(cluster, { fresh: true }).catch(() => {}).finally(() => _forecastWarming.delete(key)); }
    return hit.data;
  }
  const FC = await import("./services/forecast.js");
  const PR = await import("./services/prometheus.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  const INS = await import("./services/incident-insights.js");
  const raw = await inCluster(cluster, () => FC.collect({ query: (e) => PR.promQuery(e), range: (e, a, b, st) => PR.promRange(e, a, b, st), get: ocpGet }));
  if (!raw) throw Object.assign(new Error("The cluster is not reachable"), { status: 502 });
  const sessions = await ORCH.allSessionsOf(cluster);
  // Callers from the knowledge graph, for the predictions that would hit a service.
  const kc = sameCluster(cluster, "local") ? "local" : cluster;
  const depends = {};
  for (const p of raw.predictions.filter((x) => ["memory", "restarts", "errors", "storage"].includes(x.kind) && x.namespace).slice(0, 8)) {
    const name = p.kind === "storage" ? null : p.workload;
    if (!name) continue;
    depends[p.id] = await Promise.race([graphAsk(kc, `/api/graph/depends?ns=${encodeURIComponent(p.namespace)}&name=${encodeURIComponent(name)}`).catch(() => null), new Promise((r) => setTimeout(() => r(null), 8000))]);
  }
  const resetOf = (latest) => latest ? INS.recurrence(sessions, latest, { sameCluster }).resetAfterFix || null : null;
  const preds = FC.correlate(raw.predictions, { sessions, depends, resetOf });
  // Suggested prevention, sized like the fixes after an incident.
  const MS = await import("./services/memory-sizing.js");
  for (const p of preds) {
    p.soon = FC.isSoon(p);
    p.ifNothing = FC.ifNothing(p);
    if (p.kind === "memory" && p.limit) {
      const peak = Math.max(...(p.series || []).map(([, v]) => v));
      const g = p.series?.length > 2 ? ((p.series.at(-1)[1] - p.series[0][1]) / ((p.series.at(-1)[0] - p.series[0][0]) / 3_600_000)) : null;
      const rec = MS.recommend({ limitMi: p.limit, requestMi: null, usage: { peakMi: peak, p95Mi: null, samples: p.series.length }, growthMiPerH: g });
      p.suggestion = { text: `memory ${p.limit}Mi → ${rec.limitMi}Mi`, basis: rec.basis, fits: rec.fits, canPrevent: true };
    } else if (p.kind === "storage" && p.limit) {
      p.suggestion = { text: `expand the volume ${Math.round(p.limit)}Gi → ${Math.max(1, Math.ceil(p.limit * 1.5))}Gi`, canPrevent: true };
    } else if (p.kind === "restarts") {
      p.suggestion = { text: p.change ? "roll back the recent rollout (checked by a dry run first)" : "find the cause and fix before it crash-loops", canPrevent: true };
    } else p.suggestion = { text: p.advice || "Look into it before it happens", canPrevent: false };
  }
  const data = { predictions: preds, errors: raw.errors, at: raw.at };
  _forecastCache.set(key, { at: Date.now(), data });
  return data;
}
/** Remember what was shown as "coming up" (for accuracy) and alert for the next hour. */
async function forecastTick(cluster) {
  const data = await forecastFor(cluster, { fresh: true });
  const { st, save } = await forecastState(cluster);
  const now = Date.now();
  for (const p of data.predictions.filter((x) => x.soon)) {
    if (!st.issued[p.id] || now - Date.parse(st.issued[p.id].at) > 7 * 86400000) st.issued[p.id] = { id: p.id, at: new Date().toISOString(), etaAt: p.etaAt, kind: p.kind, namespace: p.namespace, workload: p.workload };
    const urgent = p.hours != null && p.hours <= 1 && p.confidence >= (Number(process.env.FORECAST_NOTIFY_CONFIDENCE) || 80);
    const snoozed = st.snoozed[p.id] && Date.parse(st.snoozed[p.id]) > now;
    if (urgent && !snoozed && !st.dismissed[p.id] && (!st.notified[p.id] || now - Date.parse(st.notified[p.id]) > 6 * 3600_000)) {
      try {
        const { notify } = await import("./services/notifications.js");
        const link = `${(process.env.PUBLIC_BASE_URL || process.env.CONSOLE_URL || "").replace(/\/$/, "")}/?intel=prevent&cluster=${encodeURIComponent(cluster)}`;
        await notify({ type: "prediction", severity: "warning", matchSeverity: "critical", rateKey: `prediction:${p.id}`, namespace: p.namespace || undefined,
          title: `⏱ Predicted in ${p.eta}: ${p.title}`, message: `${cluster} · confidence ${p.confidence}\n${p.detail}\n${p.signals.map((x) => `• ${x.label}: ${x.text}`).join("\n")}\nSuggested: ${p.suggestion?.text || "—"}\nOpen: ${link}`, link,
          actions: [{ label: "Prevent now / Snooze", url: link }] });
        st.notified[p.id] = new Date().toISOString();
      } catch { /* channels optional */ }
    }
  }
  for (const [id, i] of Object.entries(st.issued)) if (now - Date.parse(i.at) > 30 * 86400000) delete st.issued[id];
  await save(st);
}

async function sloAutomation() {
  const ORCH = await import("./services/incident-orchestrator.js");
  const clusters = ["local", ...Object.keys(getAllSpokes() || {}).filter((c) => !sameCluster(c, "local"))];
  for (const c of clusters) {
    try {
      const st = await sloStatus(c);
      for (const svc of st.services.filter((x) => x.status === "crit")) {
        const live = (await ORCH.listSessions({ cluster: c })).filter((x) => x.namespace === svc.namespace && !["closed", "resolved"].includes(x.state) && x.severity !== "SEV-1");
        for (const x of live) await ORCH.escalateForSlo(x.id, svc);
      }
    } catch (e) { console.error(`[slo] ${c}: ${e.message}`); }
  }
}

/** Learned fixes in Shadow: note each new incident of the same problem. */
async function learningObserve(cluster) {
  const LL = await import("./services/learning-loop.js");
  const INS = await import("./services/incident-insights.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  const ck = clusterKeyOf(cluster);
  const items = (await LL.list(ck)).filter((i) => i.status !== "retired");
  if (!items.length) return;
  for (const x of await ORCH.allSessionsOf(cluster)) {
    const pk = INS.problemOf(x.signature);
    if (pk && items.some((i) => i.problemKey === pk && Date.parse(x.detectedAt) > Date.parse(i.at))) await LL.observe(x, pk, ck);
  }
}

/* ───────────── Pre-deployment checks ───────────── */

async function precheckSettings() {
  const PC = await import("./services/precheck.js");
  const { kvStore } = await import("./utils/kv-store.js");
  const v = (await kvStore.get("precheck_settings").catch(() => null)) || {};
  return { ...PC.DEFAULT_SETTINGS, ...v, checks: { ...PC.DEFAULT_SETTINGS.checks, ...(v.checks || {}) } };
}
const _peakCache = new Map();
/** 7-day peak memory of a workload's container (Mi), short timeout, cached 10 min. */
async function precheckPeakMi(cluster, ns, workload, container) {
  const key = `${clusterKeyOf(cluster)}|${ns}|${workload}|${container || ""}`;
  const hit = _peakCache.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.v;
  const v = await inCluster(cluster, async () => {
    const PR = await import("./services/prometheus.js");
    const sel = `namespace="${ns}",pod=~"${workload}-.*"${container ? `,container="${container}"` : ',container!="",container!="POD"'}`;
    const r = await withTimeout(PR.promQuery(`max(max_over_time(container_memory_working_set_bytes{${sel}}[7d]))`), 3000).catch(() => null);
    const b = Number(r?.[0]?.value?.[1]);
    return Number.isFinite(b) && b > 0 ? Math.round(b / 1048576) : null;
  }).catch(() => null);
  _peakCache.set(key, { at: Date.now(), v });
  return v;
}
function withTimeout(p, ms) { return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]); }
let _dockerConfig;
async function precheckDockerConfig() {
  if (_dockerConfig !== undefined) return _dockerConfig;
  try { const { readFile } = await import("node:fs/promises"); _dockerConfig = process.env.PRECHECK_PULL_SECRET ? JSON.parse(await readFile(process.env.PRECHECK_PULL_SECRET, "utf8")) : null; } catch { _dockerConfig = null; }
  return _dockerConfig;
}
/**
 * Check a deployment change. newDep: the deployment as it would be (from admission, or the live one with
 * the change applied); oldDep: as it is now. Saves the run. → run record.
 */
async function runPrecheck(cluster, { newDep, oldDep = null, source = "ui", by = "operator", settings = null }) {
  const PC = await import("./services/precheck.js");
  const st = settings || await precheckSettings();
  const ns = newDep?.metadata?.namespace, name = newDep?.metadata?.name;
  const nc = newDep?.spec?.template?.spec?.containers?.[0] || {}, oc = oldDep?.spec?.template?.spec?.containers?.[0] || {};
  const image = nc.image || null, prevImage = oc.image || null;
  const imageChanged = !oldDep || image !== prevImage;
  const memLimit = nc.resources?.limits?.memory ?? null, prevMem = oc.resources?.limits?.memory ?? null;
  const memoryChanged = !oldDep || memLimit !== prevMem;
  const nsObj = await inCluster(cluster, () => ocpGet(`/api/v1/namespaces/${encodeURIComponent(ns)}`)).catch(() => null);
  const tier = Number(nsObj?.metadata?.labels?.["tcs.com/tier"]) || null;
  const [imageResult, peakMi] = await Promise.all([
    imageChanged && image && st.checks.image !== false ? PC.imageExists(image, { dockerConfig: await precheckDockerConfig(), namespace: ns,
      istag: (n, i, t) => inCluster(cluster, () => ocpGet(`/apis/image.openshift.io/v1/namespaces/${encodeURIComponent(n)}/imagestreamtags/${encodeURIComponent(`${i}:${t}`)}`)).then(() => true).catch((e) => (/404|not found/i.test(e.message) ? false : Promise.reject(e))) })
      : Promise.resolve(image && !imageChanged ? { status: "pass", detail: "image unchanged" } : null),
    memoryChanged && st.checks.memory !== false ? precheckPeakMi(cluster, ns, name, nc.name) : Promise.resolve(null),
  ]);
  const result = PC.evaluate({ image, imageResult, previousImage: prevImage && prevImage !== image ? prevImage : null,
    podSpec: newDep?.spec?.template?.spec || null, replicas: newDep?.spec?.replicas ?? null, tier,
    memoryLimit: memoryChanged ? memLimit : undefined, peakMi }, st);
  const rec = { id: `PC${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, at: new Date().toISOString(), source, by, cluster: clusterKeyOf(cluster),
    namespace: ns, workload: name, container: nc.name || null, change: { image, prevImage, imageChanged, memLimit, prevMem, memoryChanged, replicas: newDep?.spec?.replicas ?? null }, ...result, override: null };
  const { kvStore } = await import("./utils/kv-store.js");
  const all = (await kvStore.get("precheck_runs").catch(() => null)) || [];
  await kvStore.set("precheck_runs", [rec, ...all].slice(0, 200));
  if (result.verdict !== "allow" && result.fails.length) logAuditTrailEvent({ type: "action_taken", severity: result.verdict === "hold" ? "warning" : "info", title: `Pre-deployment check ${result.verdict === "hold" ? "held" : "warned"} ${ns}/${name}: ${result.fails.join(", ")}`, details: { id: rec.id, source, checks: result.checks.filter((c) => c.status === "fail").map((c) => c.detail) }, username: by, source: "precheck" }).catch(() => {});
  return rec;
}
/** Kubernetes admission (ValidatingWebhook): AdmissionReview in → AdmissionReview out. Never blocks when a check cannot run. */
async function precheckAdmission(review) {
  const PC = await import("./services/precheck.js");
  const rq = review?.request || {};
  const reply = (allowed, extra = {}) => ({ apiVersion: "admission.k8s.io/v1", kind: "AdmissionReview", response: { uid: rq.uid, allowed, ...extra } });
  try {
    if (rq.kind?.kind !== "Deployment" || !["CREATE", "UPDATE"].includes(rq.operation)) return reply(true);
    const st = await precheckSettings();
    const ns = rq.namespace || rq.object?.metadata?.namespace;
    // System namespaces pass straight through: the check is for applications, never for the platform.
    if (/^(openshift|kube)(-|$)|^openshift-mcp$/.test(ns || "")) return reply(true);
    if (st.mode === "off" || (st.namespaces?.length && !st.namespaces.includes(ns))) return reply(true);
    const n = rq.object, o = rq.oldObject || null;
    // Only changes that matter: the pod template (image, resources, probes) or a new deployment.
    if (o && JSON.stringify(n?.spec?.template?.spec) === JSON.stringify(o?.spec?.template?.spec)) return reply(true);
    const rec = await runPrecheck("local", { newDep: { ...n, metadata: { ...n.metadata, namespace: ns } }, oldDep: o, source: "admission", by: rq.userInfo?.username || "unknown" });
    const msgs = PC.messages(rec, { workload: `${ns}/${n?.metadata?.name}` });
    const link = `${(process.env.PUBLIC_BASE_URL || process.env.CONSOLE_URL || "").replace(/\/$/, "")}/?intel=changerisk&precheck=${rec.id}`;
    if (rec.verdict === "hold") return reply(false, { status: { code: 403, message: `${msgs.join(" ")} Details: ${link}`.slice(0, 1000) } });
    return reply(true, msgs.length ? { warnings: msgs } : {});
  } catch (e) {
    console.error("[precheck] admission:", e.message);
    return reply(true, { warnings: [`TCS Agentic AI pre-check could not run (${e.message}); change allowed`.slice(0, 200)] });
  }
}

/** Change risk: assess a rollout, record decisions, and the deploy gate. */
async function assessChange(cluster, { namespace, workload, image }, by) {
  const CR = await import("./services/change-risk.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  if (!namespace || !workload) throw Object.assign(new Error("namespace and workload are required"), { status: 400 });
  const live = await inCluster(cluster, async () => {
    const d = await ocpGet(`/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/deployments/${encodeURIComponent(workload)}`).catch(() => null);
    const pdbs = await ocpGet(`/apis/policy/v1/namespaces/${encodeURIComponent(namespace)}/poddisruptionbudgets`).catch(() => ({ items: [] }));
    const ns = await ocpGet(`/api/v1/namespaces/${encodeURIComponent(namespace)}`).catch(() => null);
    return { d, pdbs: pdbs?.items || [], nsLabels: ns?.metadata?.labels || {} };
  }) || {};
  const c0 = live.d?.spec?.template?.spec?.containers?.[0] || {};
  const labels = live.d?.spec?.template?.metadata?.labels || {};
  const pdb = (live.pdbs || []).some((b) => Object.entries(b.spec?.selector?.matchLabels || {}).every(([k, v]) => labels[k] === v));
  let rollouts = [];
  try {
    const { getTimeline } = await import("./services/change-timeline.js");
    const tl = await getTimeline({ namespace, fromDate: new Date(Date.now() - 90 * 86400000).toISOString(), limit: 500 });
    rollouts = (tl?.events || []).filter((e) => JSON.stringify(e).includes(workload) && /rollout|deploy|image|revision|scale/i.test(`${e.type || ""} ${e.title || e.summary || ""}`)).map((e) => ({ at: e.timestamp || e.at || e.created_at }));
  } catch { /* history optional */ }
  const sessions = await ORCH.allSessionsOf(cluster);
  const open = sessions.find((x) => x.namespace === namespace && x.target === workload && !["closed", "resolved"].includes(x.state));
  const slo = await sloStatus(cluster).catch(() => null);
  const burn = slo?.services?.find((x) => x.namespace === namespace)?.burn || 0;
  const change = { namespace, workload, fromImage: c0.image || null, toImage: image || c0.image || null, at: new Date().toISOString() };
  const facts = { replicas: live.d?.spec?.replicas ?? null, memoryLimit: c0.resources?.limits?.memory || null, readinessProbe: live.d ? !!c0.readinessProbe : null, pdb, tier: Number(live.nsLabels?.["tcs.com/tier"]) || null, openIncident: open ? (open.incidentNumber || open.id) : null, sloBurn: burn,
    history: CR.changeHistory(sessions, rollouts, { workload, namespace }) };
  const sc = CR.scoreChange(change, facts);
  // Pre-deployment checks on the change as it would be: the image exists, probes, replicas.
  let precheck = null;
  if (live.d) {
    try {
      const newDep = JSON.parse(JSON.stringify(live.d));
      if (image) newDep.spec.template.spec.containers[0].image = image;
      precheck = await runPrecheck(cluster, { newDep, oldDep: live.d, source: by === "gate" ? "pipeline" : "ui", by });
      for (const c of precheck.checks.filter((x) => x.status === "fail")) sc.reasons.unshift({ points: 40, text: `Pre-check: ${c.detail}`, tone: "bad" });
      if (precheck.fails.length) { sc.score = Math.max(sc.score, 90); sc.level = "high"; if (precheck.verdict === "hold") sc.decision = "hold"; sc.recommendation = `${precheck.todo.join("; ")}.`; }
    } catch (e) { console.error("[precheck] change risk:", e.message); }
  }
  const rec = { id: `CR${Date.now().toString(36)}`, by, ...change, facts: { ...facts, history: undefined }, history: facts.history, found: !!live.d, ...sc, precheck, humanDecision: null };
  const { kvStore } = await import("./utils/kv-store.js");
  const all = (await kvStore.get("change_risk").catch(() => null)) || {};
  const k = clusterKeyOf(cluster);
  all[k] = [rec, ...(all[k] || [])].slice(0, 50);
  await kvStore.set("change_risk", all);
  return rec;
}
async function changeRiskRoute(req, res, url, cluster, who) {
  const { kvStore } = await import("./utils/kv-store.js");
  const k = clusterKeyOf(cluster);
  const all = (await kvStore.get("change_risk").catch(() => null)) || {};
  const list = all[k] || [];
  if (req.method === "GET" && url.pathname === "/api/intelligence/change-risk") {
    const CR = await import("./services/change-risk.js");
    return sendJson(res, 200, { assessments: list, holdAt: CR.HOLD_AT() });
  }
  if (url.pathname === "/api/intelligence/change-risk/gate") {
    // Deploy gate (pipeline / Argo CD PreSync): 200 allow, 409 hold. A person's decision in the last 24 h wins.
    const q = (n) => url.searchParams.get(n) || "";
    const prior = list.find((x) => x.namespace === q("namespace") && x.workload === q("workload") && (!q("image") || x.toImage === q("image")) && x.humanDecision && Date.now() - Date.parse(x.humanDecision.at) < 86400000);
    if (prior) return sendJson(res, prior.humanDecision.decision === "block" ? 409 : 200, { allow: prior.humanDecision.decision !== "block", decision: prior.humanDecision.decision, by: prior.humanDecision.by, score: prior.score, id: prior.id });
    const rec = await assessChange(cluster, { namespace: q("namespace"), workload: q("workload"), image: q("image") || null }, "gate");
    return sendJson(res, rec.decision === "hold" ? 409 : 200, { allow: rec.decision !== "hold", score: rec.score, level: rec.level, reasons: rec.reasons.map((r) => r.text), recommendation: rec.recommendation, id: rec.id, review: `${process.env.CONSOLE_URL || ""}/#intelligence` });
  }
  if (url.pathname.startsWith("/api/intelligence/change-risk/precheck")) return precheckRoute(req, res, url, cluster, who);
  if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
  const b = await readJsonBody(req).catch(() => ({}));
  if (req.method === "POST" && url.pathname === "/api/intelligence/change-risk") return sendJson(res, 200, await assessChange(cluster, b, who));
  const dm = url.pathname.match(/^\/api\/intelligence\/change-risk\/(CR[a-z0-9]+)\/decide$/);
  if (req.method === "POST" && dm) {
    const rec = list.find((x) => x.id === dm[1]);
    if (!rec) return sendJson(res, 404, { error: "Assessment not found" });
    if (!["canary", "approve", "block"].includes(b.decision)) return sendJson(res, 400, { error: "decision must be canary, approve or block" });
    rec.humanDecision = { decision: b.decision, by: who, at: new Date().toISOString() };
    await kvStore.set("change_risk", all);
    logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Change risk ${rec.score}: ${b.decision} ${rec.namespace}/${rec.workload} → ${rec.toImage}`, details: { id: rec.id }, username: who, source: "ai-operations" }).catch(() => {});
    return sendJson(res, 200, rec);
  }
  return sendJson(res, 404, { error: "Unknown change-risk action" });
}

/**
 * Upgrade impact assessments (AI Chat card + side panel). Persistent: a change
 * waiting days for CAB keeps its assessment, card and status.
 *   GET  /api/upgrade/assessments                 list for the cluster (sidebar)
 *   POST /api/upgrade/assessments                 run {targetVersion, conversationId}
 *   GET  /api/upgrade/assessments/:id             full report (refreshes the change status)
 *   POST /api/upgrade/assessments/:id/rerun       run again for the same target
 *   POST /api/upgrade/assessments/:id/change      raise the ServiceNow change with the impact
 *   GET  /api/upgrade/assessments/:id/report.html printable report (Print → PDF)
 *   GET  /api/upgrade/assessments/:id/vms.csv | apps.csv
 */
async function upgradeAssessmentDeps(cluster) {
  const { runPreflightChecks } = await import("./tools/upgrade-preflight.js");
  const KG = await import("./services/knowledge-graph/index.js");
  return {
    get: (p) => inCluster(cluster, () => ocpGet(p)),
    preflight: (t, f) => inCluster(cluster, () => Promise.race([runPreflightChecks(t, f), new Promise((_, rej) => setTimeout(() => rej(new Error("Preflight timed out")), Number(process.env.PREFLIGHT_TIMEOUT_MS) || 90000))])),
    callersFor: KG.enabled() ? async (ns, name) => (await KG.ask(cluster, "depends", { ns, name })).callers.map((c) => c.name) : null,
  };
}
/** Cluster access for upgrade fixes, execution and certificates. */
function upgradeK(cluster) {
  const run = (fn) => inCluster(cluster, fn);
  return {
    get: (p) => run(() => ocpFetch(p)),
    post: (p, body) => run(() => ocpPost(p, body)),
    patch: (p, body, ct) => run(() => ocpPatch(p, body, ct)),
    put: (p, body) => run(() => ocpFetch(p, { method: "PUT", body: JSON.stringify(body) })),
    del: (p) => run(() => ocpDelete(p)),
  };
}
/**
 * The post-upgrade check runs on the cluster, which may not reach ServiceNow;
 * the hub adds its results to the change the first time it reads the record.
 */
async function noteValidationOnChange(rec) {
  const sn = await upgradeSnow();
  if (!sn.configured || !rec?.validation?.done || rec.validation.changeNoted || !rec.change?.sysId) return rec;
  const SN = await import("./utils/servicenow-client.js");
  const UI = await import("./services/upgrade-impact.js");
  const STORE = await import("./services/upgrade-assessment-store.js");
  const lines = (rec.validation.rows || []).map((r) => `${r.check}: before ${r.before}, after ${r.after} (${r.result})`).join("\n");
  await SN.updateRecord("change_request", rec.change.sysId, { work_notes: `Post-upgrade check by TCS Agentic AI (${rec.id}): ${rec.validation.ok ? "PASSED" : "DIFFERENCES FOUND"}\n${lines}\nTemporary changes restored: ${(rec.validation.restored || []).map((r) => r.text).join("; ") || "none"}` });
  await sn.attach?.("change_request", rec.change.sysId, `${rec.id}-post-upgrade.html`, "text/html", Buffer.from(UI.reportHtml(rec))).catch(() => {});
  return STORE.updateAssessment(rec.id, { validation: { ...rec.validation, changeNoted: new Date().toISOString() } });
}
async function upgradeSnow() {
  const SN = await import("./utils/servicenow-client.js");
  return { configured: !!process.env.SERVICENOW_INSTANCE, create: SN.createChangeRequest, attach: SN.attachFile, getRecord: SN.getRecord };
}
async function upgradeAssessmentRoute(req, res, url, cluster, who) {
  const FLOW = await import("./services/upgrade-assessment-flow.js");
  const STORE = await import("./services/upgrade-assessment-store.js");
  const UI = await import("./services/upgrade-impact.js");
  const ck = STORE.storeCluster(clusterKeyOf(cluster));
  try {
    if (url.pathname === "/api/upgrade/assessments") {
      if (req.method === "GET") {
        // Each user's starred assessments first, then newest first.
        const list = (await STORE.listAssessments({ cluster: ck, limit: Number(url.searchParams.get("limit")) || 30 })).map((a) => ({ ...a, stage: a.validation?.done ? "done" : a.execution?.completedAt ? "validate" : a.execution?.startedAt ? "upgrade" : null, starred: (a.starredBy || []).includes(who), starredBy: undefined }));
        list.sort((a, b) => Number(b.starred) - Number(a.starred));
        return sendJson(res, 200, { assessments: list });
      }
      if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
      const b = await readJsonBody(req).catch(() => ({}));
      const t = String(b.targetVersion || "").trim();
      if (!/^\d+\.\d+\.\d+$/.test(t)) return sendJson(res, 400, { error: "targetVersion must look like 4.17.12" });
      const rec = await FLOW.runAssessment({ cluster: ck, targetVersion: t, conversationId: b.conversationId || null, by: who, ...(await upgradeAssessmentDeps(cluster)) });
      logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Upgrade assessment ${rec.id}: ${ck} → ${t} (${rec.verdict}, ${rec.score})`, details: { id: rec.id }, username: who, source: "ai-ops" });
      return sendJson(res, 200, rec);
    }
    // Merged upgrade: fix blockers, start, follow, check after (cluster actions run on the cluster).
    const um = url.pathname.match(/^\/api\/upgrade\/assessments\/(UPG-\d{4}-\d{4,})\/(?:items\/([^/]+)\/(fix|accept)|(start|progress|drain-fix|validate|hold|resume|go|rollout-fix|confirm-backup))$/);
    if (um) {
      const RUN = await import("./services/upgrade-run.js");
      const { tlsProbe } = await import("./services/cert-providers.js");
      let rec0 = await STORE.getAssessment(um[1]);
      if (!rec0 || rec0.cluster !== ck) return sendJson(res, 404, { error: "Upgrade not found for this cluster" });
      const k = upgradeK(cluster);
      const probe = (h) => tlsProbe(h.host, { timeoutMs: 4000 });
      const withStage = (r) => ({ ...r, stage: RUN.stageOf(r), starred: (r.starredBy || []).includes(who), starredBy: undefined });
      try {
        if (um[4] === "progress" && req.method === "GET") return sendJson(res, 200, withStage(await RUN.refreshProgress(rec0.id, { k })));
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
        const b = await readJsonBody(req).catch(() => ({}));
        if (um[3] === "fix") {
          const itemId = decodeURIComponent(um[2]);
          const out = await RUN.fixItem(rec0.id, itemId, { k, dryRun: b.dryRun !== false, by: who });
          if (out.dryRun) return sendJson(res, 200, out);
          logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Upgrade ${rec0.id}: fix applied — ${itemId}`, details: { id: rec0.id, item: itemId }, username: who, source: "ai-ops" });
          return sendJson(res, 200, withStage(out));
        }
        if (um[3] === "accept") {
          const out = await RUN.acceptItem(rec0.id, decodeURIComponent(um[2]), { by: who, reason: b.reason, isAdmin: checkPermission(req, "manage") });
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Upgrade ${rec0.id}: accepted — ${decodeURIComponent(um[2])}`, details: { id: rec0.id, reason: b.reason || null }, username: who, source: "ai-ops" });
          return sendJson(res, 200, withStage(out));
        }
        if (um[4] === "start") {
          if (!checkPermission(req, process.env.UPGRADE_START_ROLE || "write")) return sendJson(res, 403, { error: "Not allowed to start upgrades" });
          const out = await RUN.startUpgrade(rec0.id, { k, by: who, probe });
          logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Upgrade ${rec0.id} started: ${ck} → ${rec0.targetVersion}`, details: { id: rec0.id, change: rec0.change?.number || null }, username: who, source: "ai-ops" });
          return sendJson(res, 200, withStage(out));
        }
        if (um[4] === "drain-fix") return sendJson(res, 200, withStage(await RUN.fixStuckDrain(rec0.id, String(b.pdb || ""), { k, by: who })));
        if (um[4] === "rollout-fix") {
          const out = await RUN.rolloutFix(rec0.id, String(b.reasonId || ""), { k, by: who, dryRun: b.dryRun !== false, useAlt: !!b.alt, isAdmin: checkPermission(req, "manage") });
          if (out.dryRun) return sendJson(res, 200, out);
          logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Upgrade ${rec0.id}: stuck-node fix applied — ${b.reasonId}`, details: { id: rec0.id, reason: b.reasonId }, username: who, source: "ai-ops" });
          return sendJson(res, 200, withStage(out));
        }
        if (um[4] === "hold" || um[4] === "resume" || um[4] === "go") {
          const out = um[4] === "hold" ? await RUN.holdUpgrade(rec0.id, { k, by: who, reason: b.reason }) : um[4] === "resume" ? await RUN.resumeUpgrade(rec0.id, { k, by: who }) : await RUN.goAfterCanary(rec0.id, { k, by: who });
          logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Upgrade ${rec0.id}: ${um[4] === "go" ? "go after canary" : um[4]}${b.reason ? ` — ${b.reason}` : ""}`, details: { id: rec0.id }, username: who, source: "ai-ops" });
          if (out.change?.sysId) {
            const sn = await upgradeSnow();
            if (sn.configured) { const SN = await import("./utils/servicenow-client.js"); SN.updateRecord("change_request", out.change.sysId, { work_notes: `TCS Agentic AI (${out.id}): ${um[4] === "go" ? "canary healthy — continuing with the worker pools" : um[4] === "hold" ? `upgrade held by ${who}${b.reason ? `: ${b.reason}` : ""} — no further node reboots` : `upgrade resumed by ${who}`}` }).catch(() => {}); }
          }
          return sendJson(res, 200, withStage(out));
        }
        if (um[4] === "confirm-backup") return sendJson(res, 200, withStage(await RUN.confirmBackup(rec0.id, { path: b.path, by: who })));
        if (um[4] === "validate") {
          const out = await RUN.validate(rec0.id, { k, by: who, probe });
          const sn = await upgradeSnow();
          if (sn.configured && out.change?.sysId) {
            const SN = await import("./utils/servicenow-client.js");
            const lines = (out.validation?.rows || []).map((r) => `${r.check}: before ${r.before}, after ${r.after} (${r.result})`).join("\n");
            await SN.updateRecord("change_request", out.change.sysId, { work_notes: `Post-upgrade check by TCS Agentic AI (${out.id}): ${out.validation.ok ? "PASSED" : "DIFFERENCES FOUND"}\n${lines}\nTemporary changes restored: ${(out.validation.restored || []).map((r) => r.text).join("; ") || "none"}` }).catch(() => {});
            await sn.attach?.("change_request", out.change.sysId, `${out.id}-post-upgrade.html`, "text/html", Buffer.from(UI.reportHtml(out))).catch(() => {});
            await STORE.updateAssessment(out.id, { validation: { ...out.validation, changeNoted: new Date().toISOString() } }).catch(() => {});
          }
          logAuditTrailEvent({ type: "action_taken", severity: out.validation?.ok ? "info" : "warning", title: `Upgrade ${rec0.id}: post-upgrade check ${out.validation?.ok ? "passed" : "found differences"}`, details: { id: rec0.id }, username: who, source: "ai-ops" });
          return sendJson(res, 200, withStage(out));
        }
      } catch (e) { return sendJson(res, e.status || 400, { error: e.message, code: e.code || null }); }
    }
    const m = url.pathname.match(/^\/api\/upgrade\/assessments\/(UPG-\d{4}-\d{4,})(?:\/(rerun|change|star|lock|report\.html|vms\.csv|apps\.csv))?$/);
    if (!m) return sendJson(res, 404, { error: "Unknown assessment action" });
    let rec = await STORE.getAssessment(m[1]);
    if (!rec || rec.cluster !== ck) return sendJson(res, 404, { error: "Assessment not found for this cluster" });
    const action = m[2] || null;
    if (!action && req.method === "DELETE") {
      if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
      await FLOW.removeAssessment(rec.id, who);
      logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Upgrade assessment ${rec.id} removed (${rec.cluster} → ${rec.targetVersion})`, details: { id: rec.id, cluster: rec.cluster }, username: who, source: "ai-ops" });
      return sendJson(res, 200, { removed: rec.id });
    }
    if (action === "star" && req.method === "POST") {
      const b = await readJsonBody(req).catch(() => ({}));
      const out = await FLOW.setStar(rec.id, who, b.on !== false);
      return sendJson(res, 200, { ...out, starred: (out.starredBy || []).includes(who) });
    }
    if (action === "lock" && req.method === "POST") {
      if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
      const b = await readJsonBody(req).catch(() => ({}));
      const on = b.on !== false;
      const out = await FLOW.setLock(rec.id, who, on, { isAdmin: checkPermission(req, "manage"), reason: b.reason });
      logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Upgrade assessment ${rec.id} ${on ? "locked" : "unlocked"}`, details: { id: rec.id }, username: who, source: "ai-ops" });
      return sendJson(res, 200, out);
    }
    if (!action && req.method === "GET") {
      if (rec.change?.sysId && Date.now() - Date.parse(rec.change.updatedAt || 0) > 60_000) rec = await FLOW.refreshChange(rec.id, { getRecord: (await upgradeSnow()).getRecord }).catch(() => rec);
      rec = await noteValidationOnChange(rec).catch(() => rec);
      const RUNG = await import("./services/upgrade-run.js");
      return sendJson(res, 200, { ...rec, stage: RUNG.stageOf(rec), starred: (rec.starredBy || []).includes(who), starredBy: undefined });
    }
    if (action === "report.html") { const h = UI.reportHtml(rec); res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(h) }); return res.end(h); }
    if (action === "vms.csv" || action === "apps.csv") {
      const body = action === "vms.csv" ? UI.vmCsv(rec) : UI.appCsv(rec);
      res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${rec.id}-${action === "vms.csv" ? "vm" : "app"}-impact.csv"` });
      return res.end(body);
    }
    if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
    if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
    const b = await readJsonBody(req).catch(() => ({}));
    if (action === "rerun") {
      const next = await FLOW.runAssessment({ cluster: ck, targetVersion: rec.targetVersion, conversationId: rec.conversationId, by: who, ...(await upgradeAssessmentDeps(cluster)) });
      return sendJson(res, 200, next);
    }
    if (action === "change") {
      // Accepting the risk of a failed pre-check needs the role set by UPGRADE_RISK_ACCEPT_ROLE
      // (default "manage" = administrators; "write" lets operators accept it too).
      const acceptRisk = b.acceptRisk && typeof b.acceptRisk === "object" ? b.acceptRisk : null;
      if (acceptRisk && rec.verdict === "blocked" && !checkPermission(req, process.env.UPGRADE_RISK_ACCEPT_ROLE || "manage")) {
        return sendJson(res, 403, { error: "Only an administrator can accept the risk of a failed pre-check", code: "risk_acceptance_forbidden" });
      }
      try {
        const out = await FLOW.raiseChange(rec.id, { snow: await upgradeSnow(), who, startDate: String(b.startDate || ""), endDate: String(b.endDate || ""), acceptRisk });
        const ra = out.change?.riskAccepted;
        logAuditTrailEvent({ type: "action_taken", severity: ra ? "warning" : "info",
          title: ra ? `RISK ACCEPTED: change ${out.change?.number || ""} raised from blocked upgrade assessment ${rec.id}` : `Change ${out.change?.number || ""} raised from upgrade assessment ${rec.id}`,
          details: { id: rec.id, change: out.change?.number, ...(ra ? { reason: ra.reason, blockers: ra.blockers } : {}) }, username: who, source: "ai-ops" });
        return sendJson(res, 200, out);
      } catch (e) {
        return sendJson(res, e.status || 500, { error: e.message, code: e.code || null, blockers: e.blockers || undefined });
      }
    }
    return sendJson(res, 404, { error: "Unknown assessment action" });
  } catch (e) {
    return sendJson(res, e.status || 500, { error: e.message });
  }
}

/** Automatic re-runs: the night before an approved window, and when a newer patch appears. Posts into the chat. */
// ── App Deployment Agent · bring your own templates ─────────────────────────
// Catalog (synced from the platform team's Git), Sources, and onboarding runs
// (plan → review → render → apply now or GitOps pull request). Hub records:
// the hub renders and checks; the deploy itself still goes through
// /api/automation/deploy on the target cluster.
async function untgz(buf) {
  const { gunzipSync } = await import("node:zlib");
  const tarStream = (await import("tar-stream")).default;
  const data = gunzipSync(buf);
  const files = {};
  let total = 0;
  await new Promise((resolve, reject) => {
    const ex = tarStream.extract();
    ex.on("entry", (h, stream, next) => {
      const chunks = [];
      stream.on("data", (c) => chunks.push(c));
      stream.on("end", () => {
        const name = String(h.name || "").replace(/^\.\//, "");
        if (h.type === "file" && name && !name.includes("..")) {
          const b = Buffer.concat(chunks);
          total += b.length;
          if (total > 8 << 20) return reject(new Error("Chart archive is larger than 8 MB"));
          files[name] = b.includes(0) ? { b64: b.toString("base64") } : b.toString("utf8");
        }
        next();
      });
      stream.resume();
    });
    ex.on("finish", resolve);
    ex.on("error", reject);
    ex.end(data);
  });
  return files;
}

async function appTemplatesRoute(req, res, url, who) {
  const CAT = await import("./services/app-template-catalog.js");
  const RUNS = await import("./services/app-template-runs.js");
  const { toolVersions } = await import("./services/app-template-render.js");
  const git = await import("./services/remediation/git-providers.js");
  const p = url.pathname;
  const isWrite = req.method !== "GET";
  if (isWrite && !checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
  const fail = (e) => sendJson(res, e.status || 400, { error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.errors ? { errors: e.errors } : {}) });
  try {
    if (p === "/api/app-templates" && req.method === "GET") {
      const [list, settings, tools] = await Promise.all([CAT.listCatalog(), CAT.getSettings(), toolVersions()]);
      const tRepo = settings.templatesRepoUrl ? git.parseRepoUrl(settings.templatesRepoUrl) : null;
      const aRepo = settings.appsRepoUrl ? git.parseRepoUrl(settings.appsRepoUrl) : null;
      return sendJson(res, 200, {
        ...list, tools,
        settings: { ...settings, templatesToken: tRepo ? { host: tRepo.host, env: tRepo.tokenEnv, configured: tRepo.configured } : null, appsToken: aRepo ? { host: aRepo.host, env: aRepo.tokenEnv, configured: aRepo.configured } : null },
        approvedCount: list.items.filter((t) => t.state === "approved").length,
      });
    }
    if (p === "/api/app-templates/settings") {
      if (req.method === "GET") return sendJson(res, 200, await CAT.getSettings());
      if (req.method !== "PUT" && req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
      if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Only an administrator can change template sources" });
      const saved = await CAT.saveSettings(await readJsonBody(req).catch(() => ({})), who);
      logAuditTrailEvent({ type: "config_change", severity: "info", title: "App template sources updated", details: { templatesRepoUrl: saved.templatesRepoUrl, appsRepoUrl: saved.appsRepoUrl, approval: saved.approval }, username: who, source: "ai-ops" });
      return sendJson(res, 200, saved);
    }
    if (p === "/api/app-templates/sync" && req.method === "POST") {
      const out = await CAT.syncFromGit({ git, by: who });
      logAuditTrailEvent({ type: "action_taken", severity: "info", title: `App templates synced at ${String(out.commit).slice(0, 12)}: ${out.added} new, ${out.changed} changed, ${out.removed} removed`, details: out, username: who, source: "ai-ops" });
      return sendJson(res, 200, out);
    }
    if (p === "/api/app-templates/upload" && req.method === "POST") {
      const b = await readJsonBody(req).catch(() => ({}));
      let files;
      if (typeof b.yaml === "string" && b.yaml.trim()) files = { [`${String(b.name || "template").replace(/[^\w.-]/g, "-")}.yaml`]: b.yaml.slice(0, 1 << 20) };
      else if (typeof b.tgz === "string" && b.tgz) files = await untgz(Buffer.from(b.tgz, "base64"));
      else return sendJson(res, 400, { error: "Paste an OpenShift Template, or upload a packaged Helm chart (.tgz)" });
      const added = await CAT.addUploaded({ files, by: who });
      logAuditTrailEvent({ type: "action_taken", severity: "info", title: `App template uploaded: ${added.map((t) => t.id).join(", ")}`, details: { ids: added.map((t) => t.id) }, username: who, source: "ai-ops" });
      return sendJson(res, 200, { added: added.map(CAT.summary) });
    }
    const tm = p.match(/^\/api\/app-templates\/t\/([^/]+)(?:\/(decision|recheck))?$/);
    if (tm) {
      const id = decodeURIComponent(tm[1]);
      if (!tm[2] && req.method === "GET") { const t = await CAT.getTemplate(id); return t ? sendJson(res, 200, t) : sendJson(res, 404, { error: "Template not found" }); }
      if (tm[2] === "recheck" && req.method === "POST") return sendJson(res, 200, CAT.summary(await CAT.recheck(id)));
      if (tm[2] === "decision" && req.method === "POST") {
        const b = await readJsonBody(req).catch(() => ({}));
        if (!checkPermission(req, process.env.APP_TEMPLATE_APPROVER_ROLE || "manage")) return sendJson(res, 403, { error: "Only a template approver can decide", code: "approver_only" });
        const t = await CAT.decide(id, { decision: b.decision, reason: b.reason, by: who, isAdmin: checkPermission(req, "manage") });
        logAuditTrailEvent({ type: "action_taken", severity: t.exception && b.decision === "approve" ? "warning" : "info", title: `App template ${id}: ${b.decision}${t.exception && b.decision === "approve" ? " (exception — checks failed)" : ""}`, details: { id, decision: b.decision, reason: b.reason || null }, username: who, source: "ai-ops" });
        return sendJson(res, 200, CAT.summary(t));
      }
      return sendJson(res, 405, { error: "Method not allowed" });
    }
    const cluster = clusterKey(requestedCluster(url) || "local");
    if (p === "/api/app-templates/runs" && req.method === "GET") return sendJson(res, 200, { runs: await RUNS.listRuns({ cluster, limit: Number(url.searchParams.get("limit")) || 30 }) });
    if (p === "/api/app-templates/plan" && req.method === "POST") {
      if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
      const b = await readJsonBody(req).catch(() => ({}));
      const run = await RUNS.planRun({
        requirement: String(b.requirement || "").slice(0, 120000), namespace: String(b.namespace || "").trim(), cluster, by: who,
        source: { name: b.sourceName ? String(b.sourceName).slice(0, 200) : null, url: b.sourceUrl ? String(b.sourceUrl).slice(0, 2000) : null },
        extractAI: async (parsed) => (await extractAIS(parsed, {}))?.intent,
      });
      logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Onboarding ${run.id} planned: ${run.appName} → ${cluster}/${run.namespace} (${run.tiers.filter((t) => t.template).length}/${run.tiers.length} tiers on templates)`, details: { id: run.id }, username: who, source: "ai-ops" });
      return sendJson(res, 200, run);
    }
    const rm = p.match(/^\/api\/app-templates\/runs\/(ONB-\d{4}-\d{4,})(?:\/(tier|render|delivery|pr))?$/);
    if (!rm) return sendJson(res, 404, { error: "Unknown templates endpoint" });
    const existing = await RUNS.getRun(rm[1]);
    if (!existing || existing.cluster !== cluster) return sendJson(res, 404, { error: "Onboarding not found for this cluster" });
    const action = rm[2] || null;
    if (!action && req.method === "GET") return sendJson(res, 200, existing);
    if (action === "pr" && req.method === "GET") return sendJson(res, 200, await RUNS.refreshPullRequest(existing.id, { git }));
    if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
    const b = await readJsonBody(req).catch(() => ({}));
    if (action === "tier") return sendJson(res, 200, await RUNS.updateTier(existing.id, String(b.tier || ""), { template: b.template, set: b.set, unset: b.unset, confirm: b.confirm }, who));
    if (action === "render") {
      const out = await RUNS.renderRun(existing.id, { by: who, profile: b.profile });
      return sendJson(res, 200, { run: out.run, manifests: out.manifests, yaml: out.yaml, namespace: out.run.namespace, appName: out.run.appName });
    }
    if (action === "delivery") {
      const run = await RUNS.recordDelivery(existing.id, { kind: b.kind, ok: b.ok, cluster, deployId: b.deployId, changeRequest: b.changeRequest, by: who });
      if (b.kind === "applied") logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Onboarding ${run.id} applied to ${cluster}/${run.namespace}`, details: { id: run.id, deployId: b.deployId || null }, username: who, source: "ai-ops" });
      return sendJson(res, 200, run);
    }
    if (action === "pr") {
      const SN = await import("./utils/servicenow-client.js");
      const run = await RUNS.openPullRequest(existing.id, { git, snow: process.env.SERVICENOW_INSTANCE ? { createChangeRequest: SN.createChangeRequest } : null, by: who });
      logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Onboarding ${run.id}: pull request #${run.pr?.number} opened for ${run.appName}`, details: { id: run.id, pr: run.pr?.url, change: run.change?.number || null }, username: who, source: "ai-ops" });
      return sendJson(res, 200, run);
    }
    return sendJson(res, 404, { error: "Unknown action" });
  } catch (e) { return fail(e); }
}

// ── Certificates: inventory, providers, renewal / procurement requests ──────
async function certDeps(cluster) {
  const CP = await import("./services/cert-providers.js");
  const SN = await import("./utils/servicenow-client.js");
  const settings = await CP.getProviderSettings();
  return { k: upgradeK(cluster), digicert: CP.digicertClient(), snow: process.env.SERVICENOW_INSTANCE ? { createIncident: SN.createIncident } : null, pkiGroup: settings.providers.find((p) => p.id === "pki-team")?.assignmentGroup || null };
}

async function certsRoute(req, res, url, who) {
  const CP = await import("./services/cert-providers.js");
  const INV = await import("./services/cert-inventory.js");
  const p = url.pathname;
  const cluster = requestedCluster(url) || "local";
  const ck = clusterKey(cluster);
  try {
    if (p === "/api/certs/providers") {
      if (req.method === "GET") return sendJson(res, 200, { ...(await CP.getProviderSettings()), digicertKey: !!process.env.DIGICERT_API_KEY });
      if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Only an administrator can change certificate providers" });
      const saved = await CP.saveProviderSettings(await readJsonBody(req).catch(() => ({})), who);
      logAuditTrailEvent({ type: "config_change", severity: "info", title: "Certificate providers updated", details: { defaults: saved.defaults }, username: who, source: "ai-ops" });
      return sendJson(res, 200, saved);
    }
    if (p === "/api/certs/providers/digicert/test" && req.method === "POST") {
      try { const me = await CP.digicertClient().test(); return sendJson(res, 200, { ok: true, account: me?.container?.name || me?.username || "connected" }); }
      catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
    }
    const k = upgradeK(cluster);
    if (p === "/api/certs" && req.method === "GET") {
      const [data, issuers, settings, requests] = await Promise.all([INV.collectCertData(k.get), CP.discoverIssuers(k.get), CP.getProviderSettings(), CP.listRequests({ cluster: ck })]);
      const inv = INV.buildCertInventory(data, { windowAt: url.searchParams.get("windowAt") || null });
      const certs = inv.certs.map((c) => ({ ...c, suggested: c.owner.kind === "openshift" ? null : CP.suggestProvider(c, settings, issuers) }));
      return sendJson(res, 200, { cluster: ck, ...inv, certs, issuers, providers: settings.providers, defaults: settings.defaults, requests, digicertKey: !!process.env.DIGICERT_API_KEY });
    }
    if (p === "/api/certs/requests" && req.method === "GET") return sendJson(res, 200, { requests: await CP.listRequests({ cluster: ck }) });
    if (p === "/api/certs/requests" && req.method === "POST") {
      if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
      const b = await readJsonBody(req).catch(() => ({}));
      const [data, issuers, settings] = await Promise.all([INV.collectCertData(k.get), CP.discoverIssuers(k.get), CP.getProviderSettings()]);
      const cert = INV.buildCertInventory(data).certs.find((c) => c.id === b.certId);
      const r = await CP.createRequest({ cluster: ck, cert, providerId: String(b.providerId || ""), by: who, assessmentId: b.assessmentId || null, settings, issuers });
      logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Certificate request ${r.id}: ${r.target.namespace}/${r.target.name} via ${r.provider.name}`, details: { id: r.id }, username: who, source: "ai-ops" });
      return sendJson(res, 200, r);
    }
    const m = p.match(/^\/api\/certs\/requests\/(CRT-\d{4}-\d{4,})(?:\/(approve|advance|upload|csr))?$/);
    if (!m) return sendJson(res, 404, { error: "Unknown certificates endpoint" });
    const existing = await CP.getRequest(m[1]);
    if (!existing || existing.cluster !== ck) return sendJson(res, 404, { error: "Request not found for this cluster" });
    if (!m[2] && req.method === "GET") return sendJson(res, 200, existing);
    if (m[2] === "csr" && req.method === "GET") {
      if (!existing.csr) return sendJson(res, 404, { error: "No CSR for this request" });
      res.writeHead(200, { "Content-Type": "application/pkcs10", "Content-Disposition": `attachment; filename="${existing.id}.csr"` });
      return res.end(existing.csr);
    }
    if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
    if (m[2] === "approve") {
      if (!checkPermission(req, process.env.CERT_APPROVER_ROLE || "manage")) return sendJson(res, 403, { error: "Only a certificate approver can approve" });
      const r = await CP.approveRequest(existing.id, { by: who, deps: await certDeps(cluster) });
      logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Certificate request ${r.id} approved — ${r.status}`, details: { id: r.id, provider: r.provider.name }, username: who, source: "ai-ops" });
      return sendJson(res, 200, r);
    }
    if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
    if (m[2] === "advance") return sendJson(res, 200, await CP.advanceRequest(existing.id, { deps: await certDeps(cluster) }));
    if (m[2] === "upload") {
      const b = await readJsonBody(req).catch(() => ({}));
      const r = await CP.uploadIssued(existing.id, String(b.pem || "").slice(0, 200000), { deps: await certDeps(cluster) });
      logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Certificate request ${r.id}: certificate uploaded and installed (${r.status})`, details: { id: r.id }, username: who, source: "ai-ops" });
      return sendJson(res, 200, r);
    }
    return sendJson(res, 404, { error: "Unknown action" });
  } catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
}

// ── Node rollouts: every node pool rollout, watched (ROL-…) ─────────────────
async function rolloutsRoute(req, res, url, who) {
  const NR = await import("./services/node-rollout.js");
  const RUN = await import("./services/upgrade-run.js");
  const cluster = requestedCluster(url) || "local";
  const ck = clusterKey(cluster);
  try {
    if (url.pathname === "/api/rollouts" && req.method === "GET") return sendJson(res, 200, { rollouts: await NR.listRollouts({ cluster: ck }) });
    const m = url.pathname.match(/^\/api\/rollouts\/(ROL-\d{4}-\d{4,})(?:\/(hold|resume|fix))?$/);
    if (!m) return sendJson(res, 404, { error: "Unknown rollouts endpoint" });
    const r = await NR.getRollout(m[1]);
    if (!r || r.cluster !== ck) return sendJson(res, 404, { error: "Rollout not found for this cluster" });
    if (!m[2] && req.method === "GET") return sendJson(res, 200, r);
    if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
    if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
    const b = await readJsonBody(req).catch(() => ({}));
    const k = upgradeK(cluster);
    let out;
    if (m[2] === "hold") out = await NR.hold(r.id, { k, runOp: RUN.runOp, by: who, reason: b.reason });
    else if (m[2] === "resume") out = await NR.resume(r.id, { k, runOp: RUN.runOp, by: who });
    else {
      out = await NR.fixReason(r.id, String(b.reasonId || ""), { k, runOp: RUN.runOp, restoreOp: RUN.restoreOp, dryRun: b.dryRun !== false, by: who, useAlt: !!b.alt, isAdmin: checkPermission(req, "manage") });
      if (out.dryRun) return sendJson(res, 200, out);
    }
    logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Node rollout ${r.id} (${r.pool}): ${m[2]}${b.reasonId ? ` — ${b.reasonId}` : ""}${b.reason ? ` — ${b.reason}` : ""}`, details: { id: r.id }, username: who, source: "ai-ops" });
    return sendJson(res, 200, out);
  } catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
}

/** Watch node pools on this server's reachable clusters; open / update / close rollout records. */
async function pollRollouts() {
  try {
    const NR = await import("./services/node-rollout.js");
    const RUN = await import("./services/upgrade-run.js");
    const STORE = await import("./services/upgrade-assessment-store.js");
    const spoke = String(process.env.MCP_MODE || "").toLowerCase() === "spoke";
    let clusters = ["local"];
    if (!spoke) { try { const CC = await import("./utils/cluster-credentials.js"); clusters = [...clusters, ...((await CC.list()) || []).map((c) => c.name || c.clusterName || c).filter((n) => typeof n === "string" && hasCredentials(n))]; } catch { /* local only */ } }
    const running = (await STORE.listAssessments({ limit: 50 })).filter((a) => a.execution?.startedAt && !a.execution?.completedAt);
    for (const c of [...new Set(clusters)]) {
      const ck = clusterKey(c === "local" ? "local" : c);
      const up = running.find((a) => a.cluster === STORE.storeCluster(c));
      await NR.tick({ cluster: ck, k: upgradeK(c), runOp: RUN.runOp, restoreOp: RUN.restoreOp, upgradeId: up?.id || null }).catch((e) => console.error(`[rollouts] ${c}: ${e.message}`));
    }
  } catch (e) { console.error("[rollouts]", e.message); }
}

/** Hub: a rollout stuck for long raises ONE incident, linked; it closes when the rollout moves on. */
async function linkRolloutIncidents() {
  if (String(process.env.MCP_MODE || "").toLowerCase() === "spoke") return;
  try {
    const NR = await import("./services/node-rollout.js");
    const ORCH = await import("./services/incident-orchestrator.js");
    const after = Number(process.env.ROLLOUT_INCIDENT_MIN || 20);
    for (const row of await NR.listRollouts()) {
      const r = await NR.getRollout(row.id);
      if (!r) continue;
      if (r.incident?.sessionId) {
        if (r.status === "stuck") { await ORCH.touchManaged(r.incident.sessionId).catch(() => {}); continue; }
        if (!r.incident.closedAt) {
          await ORCH.closeManaged(r.incident.sessionId, r.status === "done" ? `Node rollout ${r.id} finished: pool ${r.pool} done` : `Node rollout ${r.id} is moving again (${r.status})`).catch(() => {});
          r.incident.closedAt = new Date().toISOString(); await NR.saveRollout(r);
        }
        continue;
      }
      if (r.status !== "stuck" || (row.stuckMin ?? 0) < after) continue;
      const det = NR.incidentDetection(r);
      if (!det) continue;
      const s = await ORCH.promoteDetection(det, { cluster: r.cluster, actor: "rollout watcher" }).catch((e) => { console.error(`[rollouts] incident for ${r.id}: ${e.message}`); return null; });
      if (s) { r.incident = { sessionId: s.id, number: s.incidentNumber || null, at: new Date().toISOString() }; r.history = [...(r.history || []), { at: new Date().toISOString(), by: "watcher", text: `Stuck over ${after} min — incident ${s.incidentNumber || s.id} raised, linked here` }]; await NR.saveRollout(r); }
    }
  } catch (e) { console.error("[rollouts] incidents:", e.message); }
}

/** Move open certificate requests on (this server's own cluster). */
async function pollCertRequests() {
  try {
    const CP = await import("./services/cert-providers.js");
    // PKI-team requests approved on a cluster that cannot reach ServiceNow: the hub raises the ticket.
    if (String(process.env.MCP_MODE || "").toLowerCase() !== "spoke" && process.env.SERVICENOW_INSTANCE) {
      const SN = await import("./utils/servicenow-client.js");
      for (const row of await CP.listRequests()) {
        if (row.status !== "waiting_pki") continue;
        await CP.raisePkiTicket(row.id, { createIncident: SN.createIncident, pkiGroup: (await CP.getProviderSettings()).providers.find((p) => p.id === "pki-team")?.assignmentGroup || null }).catch(() => {});
      }
    }
    for (const id of await CP.openRequests()) {
      const r = await CP.getRequest(id);
      if (!r || !sameCluster(r.cluster, "local")) continue;
      await CP.advanceRequest(id, { deps: await certDeps("local") }).catch(() => {});
    }
  } catch (e) { console.error("[certs] poll:", e.message); }
}

/** Sync the template catalog on its schedule and follow open onboarding pull requests. */
let _appTplLastSync = 0;
async function pollAppTemplates() {
  if (String(process.env.MCP_MODE || "").toLowerCase() === "spoke") return;
  try {
    const CAT = await import("./services/app-template-catalog.js");
    const RUNS = await import("./services/app-template-runs.js");
    const git = await import("./services/remediation/git-providers.js");
    const s = await CAT.getSettings();
    if (s.templatesRepoUrl && s.syncMinutes > 0 && Date.now() - _appTplLastSync > s.syncMinutes * 60_000) {
      _appTplLastSync = Date.now();
      await CAT.syncFromGit({ git, by: "scheduled sync" }).catch((e) => console.error("[app-templates] sync:", e.message));
    }
    for (const id of await RUNS.openPullRequests()) await RUNS.refreshPullRequest(id, { git }).catch(() => {});
  } catch (e) { console.error("[app-templates] poll:", e.message); }
}

async function pollUpgradeAssessments() {
  try {
    const FLOW = await import("./services/upgrade-assessment-flow.js");
    const STORE = await import("./services/upgrade-assessment-store.js");
    // Only clusters this process can really read: on a spoke, itself; on the hub, its own cluster
    // and clusters with stored credentials or a live agent channel. Never assess one cluster
    // through another's API (a spoke reached only by proxy re-runs its own assessments).
    const reachable = (c) => (String(process.env.MCP_MODE || "").toLowerCase() === "spoke" ? c === STORE.storeCluster("local") : c === "local" || hasCredentials(c) || hasActiveChannel(c));
    const list = (await STORE.listAssessments({ limit: 100 })).filter((x) => reachable(x.cluster));
    const snow = await upgradeSnow();
    for (const a of list.filter((x) => x.status === "current" && x.change?.sysId && !["closed", "rejected"].includes(x.change.status))) {
      await FLOW.refreshChange(a.id, { getRecord: snow.getRecord }).catch(() => {});
    }
    const fresh = (await STORE.listAssessments({ limit: 100 })).filter((x) => reachable(x.cluster));
    const updates = {};
    for (const c of [...new Set(fresh.filter((x) => x.status === "current").map((x) => x.cluster))]) {
      const cv = await inCluster(c === STORE.storeCluster("local") ? "local" : c, () => ocpGet("/apis/config.openshift.io/v1/clusterversions/version")).catch(() => null);
      updates[c] = (cv?.status?.availableUpdates || []).map((u) => u.version);
    }
    const { addMessage } = await import("./services/chat-history.js");
    for (const d of FLOW.dueReruns(fresh, { updates, beforeHours: Number(process.env.UPGRADE_RERUN_BEFORE_HOURS) || 24 })) {
      try {
        const target = d.cluster === STORE.storeCluster("local") ? "local" : d.cluster;
        const rec = await FLOW.runAssessment({ cluster: d.cluster, targetVersion: d.targetVersion, auto: d.reason, by: "automatic", ...(await upgradeAssessmentDeps(target)) });
        if (rec.conversationId) await addMessage(rec.conversationId, { role: "assistant", content: FLOW.rerunMessage(rec, d.reason), provider: "built-in", cluster: d.cluster }).catch(() => {});
        console.log(`[upgrade-assessment] ${d.reason} re-run ${rec.id} for ${d.cluster} → ${d.targetVersion}`);
      } catch (e) { console.error(`[upgrade-assessment] re-run ${d.cluster} → ${d.targetVersion}: ${e.message}`); }
    }
  } catch (e) { console.error("[upgrade-assessment] poll:", e.message); }
}

/** Pre-deployment checks: runs, settings (Enforce needs a second admin), override, apply the safe value, undo. */
async function precheckRoute(req, res, url, cluster, who) {
  const PC = await import("./services/precheck.js");
  const { kvStore } = await import("./utils/kv-store.js");
  const runs = (await kvStore.get("precheck_runs").catch(() => null)) || [];
  const base = "/api/intelligence/change-risk/precheck";
  if (req.method === "GET" && url.pathname === base) return sendJson(res, 200, { runs: runs.filter((r) => r.cluster === clusterKeyOf(cluster)).slice(0, 50), settings: await precheckSettings(), checks: PC.CHECKS, canManage: checkPermission(req, "manage") });
  if (url.pathname === `${base}/settings` && req.method === "PUT") {
    if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Settings need the Admin role" });
    const b = await readJsonBody(req).catch(() => ({}));
    const cur = await precheckSettings();
    const next = { ...cur, namespaces: Array.isArray(b.namespaces) ? b.namespaces.map(String).filter(Boolean).slice(0, 100) : cur.namespaces, checks: { ...cur.checks, ...(b.checks || {}) } };
    const mode = ["off", "warn", "enforce"].includes(b.mode) ? b.mode : cur.mode;
    // Turning on Enforce (or changing the mode at all) is proposed and needs a second admin, unless sign-in is off.
    if (mode !== cur.mode) { if (getAuthMode() === "none") next.mode = mode; else next.pending = { mode, by: who, at: new Date().toISOString() }; }
    await kvStore.set("precheck_settings", next);
    logAuditTrailEvent({ type: "action_taken", severity: "info", title: next.pending && next.pending.by === who ? `Pre-deployment checks: mode ${mode} proposed` : "Pre-deployment checks settings changed", details: { mode: next.mode, pending: next.pending, checks: next.checks, namespaces: next.namespaces }, username: who, source: "precheck" }).catch(() => {});
    return sendJson(res, 200, next);
  }
  if (url.pathname === `${base}/settings/approve` && req.method === "POST") {
    if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Approving needs the Admin role" });
    const cur = await precheckSettings();
    if (!cur.pending) return sendJson(res, 400, { error: "Nothing waiting for approval" });
    const b = await readJsonBody(req).catch(() => ({}));
    if (b.reject) { await kvStore.set("precheck_settings", { ...cur, pending: null }); return sendJson(res, 200, { ...cur, pending: null }); }
    if (cur.pending.by === who) return sendJson(res, 403, { error: "A second admin must approve the mode change" });
    const next = { ...cur, mode: cur.pending.mode, pending: null };
    await kvStore.set("precheck_settings", next);
    logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Pre-deployment checks: mode ${next.mode} approved (proposed by ${cur.pending.by})`, details: {}, username: who, source: "precheck" }).catch(() => {});
    return sendJson(res, 200, next);
  }
  const m = url.pathname.match(new RegExp(`^${base}/(PC[a-z0-9]+)/(override|apply-safe|undo)$`));
  if (!m || req.method !== "POST") return sendJson(res, 404, { error: "Unknown pre-check action" });
  const rec = runs.find((r) => r.id === m[1]);
  if (!rec) return sendJson(res, 404, { error: "Pre-check not found" });
  const b = await readJsonBody(req).catch(() => ({}));
  const save = async () => kvStore.set("precheck_runs", runs);
  if (m[2] === "override") {
    if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Override needs the Admin role" });
    const reason = String(b.reason || "").trim().slice(0, 300);
    if (reason.length < 5) return sendJson(res, 400, { error: "Give a reason for the override" });
    rec.override = { by: who, at: new Date().toISOString(), reason };
    await save();
    logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Pre-deployment check overridden for ${rec.namespace}/${rec.workload}`, details: { id: rec.id, reason, fails: rec.fails }, username: who, source: "precheck" }).catch(() => {});
    return sendJson(res, 200, rec);
  }
  if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
  // Apply the safe memory value, or undo the change (previous image / limit): a patch, dry-run first.
  const patch = m[2] === "apply-safe"
    ? (rec.safeMemory && rec.container ? { spec: { template: { spec: { containers: [{ name: rec.container, resources: { limits: { memory: rec.safeMemory } } }] } } } } : null)
    : (rec.container && (rec.change.prevImage || rec.change.prevMem) ? { spec: { template: { spec: { containers: [{ name: rec.container, ...(rec.change.imageChanged && rec.change.prevImage ? { image: rec.change.prevImage } : {}), ...(rec.change.memoryChanged && rec.change.prevMem ? { resources: { limits: { memory: rec.change.prevMem } } } : {}) }] } } } } : null);
  if (!patch) return sendJson(res, 400, { error: m[2] === "apply-safe" ? "No safe memory value for this check" : "Nothing to undo: the previous value is not known" });
  const path = `/apis/apps/v1/namespaces/${encodeURIComponent(rec.namespace)}/deployments/${encodeURIComponent(rec.workload)}`;
  try {
    await inCluster(rec.cluster, async () => {
      await ocpFetch(`${path}?dryRun=All`, { method: "PATCH", headers: { "Content-Type": "application/strategic-merge-patch+json" }, body: JSON.stringify(patch) });
      await ocpFetch(path, { method: "PATCH", headers: { "Content-Type": "application/strategic-merge-patch+json" }, body: JSON.stringify(patch) });
    });
  } catch (e) { return sendJson(res, 502, { error: `The change was not applied: ${e.message}` }); }
  rec.action = { kind: m[2], by: who, at: new Date().toISOString(), patch };
  await save();
  logAuditTrailEvent({ type: "action_taken", severity: "info", title: `${m[2] === "apply-safe" ? `Safe memory ${rec.safeMemory} applied` : "Change undone"} on ${rec.namespace}/${rec.workload} (pre-deployment check)`, details: { id: rec.id, patch }, username: who, source: "precheck" }).catch(() => {});
  return sendJson(res, 200, rec);
}

/** Hourly: Problem records after N occurrences; Monday morning: the weekly report to Teams / Slack / webhook. */
async function problemsAndReports() {
  const INS = await import("./services/incident-insights.js");
  const ORCH = await import("./services/incident-orchestrator.js");
  const { kvStore } = await import("./utils/kv-store.js");
  const clusters = ["local", ...Object.keys(getAllSpokes() || {}).filter((c) => !sameCluster(c, "local"))];
  const after = problemAutoAfter();
  const now = new Date();
  const weekKey = `${now.getFullYear()}-W${Math.ceil(((now - new Date(now.getFullYear(), 0, 1)) / 86400000 + 1) / 7)}`;
  const sent = (await kvStore.get("weekly_report_sent").catch(() => null)) || {};
  const reportDue = now.getDay() === Number(process.env.WEEKLY_REPORT_DAY ?? 1) && now.getHours() >= Number(process.env.WEEKLY_REPORT_HOUR ?? 8) && String(process.env.WEEKLY_REPORT || "on").toLowerCase() !== "off";
  for (const c of clusters) {
    try {
      const list = INS.recurringProblems(await ORCH.allSessionsOf(c), { cluster: c, sameCluster });
      if (after && process.env.SERVICENOW_INSTANCE) for (const p of list.filter((x) => x.count >= after)) await raiseProblem(c, p).catch((e) => console.error(`[problems] ${c}: ${e.message}`));
      if (reportDue && sent[c] !== weekKey) {
        const probs = (await kvStore.get("problem_records").catch(() => null)) || {};
        const text = INS.weeklyReport({ cluster: c, problems: list.map((p) => ({ ...p, problemNumber: probs[`${clusterKeyOf(c)}|${p.key}`]?.number })), stats: await weekStats(c) });
        const { notify } = await import("./services/notifications.js");
        await notify({ type: "report", severity: "info", title: `AI Operations weekly report · ${c === "local" ? "hub cluster" : c}`, message: text, cluster: c }).catch(() => {});
        sent[c] = weekKey;
      }
    } catch (e) { console.error(`[problems] ${c}: ${e.message}`); }
  }
  if (reportDue) await kvStore.set("weekly_report_sent", sent).catch(() => {});
}
const _graphSync = { running: null, at: null };
function graphFleetSync() {
  if (_graphSync.running) return _graphSync.running;
  _graphSync.running = (async () => {
    const KG = await import("./services/knowledge-graph/index.js");
    try { return await KG.syncFleet(graphClusters(), (c) => graphAsk(c, "/api/graph/export")); }
    finally { _graphSync.at = new Date().toISOString(); _graphSync.running = null; }
  })();
  return _graphSync.running;
}
// ── AI answer accuracy (hub orchestration, agent runs) ──
async function qualityCall(cluster, method, path, body) {
  if (hasSpoke(cluster)) {
    const headers = { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) };
    if (_graphToken()) headers.Authorization = `Bearer ${_graphToken()}`;
    const r = await fedFetch(new URL(path, getSpokeUrl(cluster)).toString(), { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000) });
    if (r.status === 404) throw new Error(`The agent on ${cluster} is an older version: redeploy it for AI accuracy runs`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `${cluster} answered ${r.status}`);
    return j;
  }
  if (cluster !== "local") throw new Error(`${cluster} has no agent`);
  const u = new URL(path, "http://x");
  if (method === "POST") return { id: aiEvalStart(body || {}) };
  return aiEvalStatus(u.pathname.split("/").pop());
}
const _aiEval = new Map(); // id → job (on the agent)
/** Start a run on this cluster: generate questions from the live cluster, ask this agent's chat, score. */
function aiEvalStart({ custom = [], max = Number(process.env.AI_QUALITY_MAX_QUESTIONS) || 150 } = {}) {
  const running = [..._aiEval.values()].find((j) => j.status === "running");
  if (running) return running.id;
  const id = `ev-${Date.now().toString(36)}`;
  const job = { id, status: "running", done: 0, total: 0, startedAt: new Date().toISOString() };
  _aiEval.set(id, job);
  for (const k of [..._aiEval.keys()].slice(0, -5)) _aiEval.delete(k);
  (async () => {
    const Q = await import("./services/ai-quality.js");
    const list = async (path) => { try { return (await ocpFetch(path))?.items || []; } catch { return []; } };
    const [nodes, pods, deployments, clusteroperators] = await Promise.all([list("/api/v1/nodes"), list("/api/v1/pods?limit=5000"), list("/apis/apps/v1/deployments"), list("/apis/config.openshift.io/v1/clusteroperators")]);
    let clusterversion = null;
    try { clusterversion = await ocpFetch("/apis/config.openshift.io/v1/clusterversions/version"); } catch { /* not OpenShift */ }
    const qs = [...Q.generateQuestions({ nodes, pods, deployments, clusteroperators, clusterversion }, { max }), ...(Array.isArray(custom) ? custom.slice(0, 50) : [])];
    job.total = qs.length;
    const port = parseInt(process.env.MCP_SERVER_PORT, 10) || 3000;
    const tok = process.env.MCP_API_TOKEN || process.env.HUB_API_TOKEN || "";
    const ask = async (question) => {
      const t0 = Date.now();
      const r = await fetch(`http://127.0.0.1:${port}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify({ message: question, stream: false, source: "ai-quality" }), signal: AbortSignal.timeout(120_000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `chat answered ${r.status}`);
      return { reply: j.reply || "", provider: j.provider || null, usage: j.usage || null, ms: Date.now() - t0 };
    };
    const results = await Q.runQuestions(qs, ask, { concurrency: Number(process.env.AI_QUALITY_CONCURRENCY) || 2, onProgress: (d) => { job.done = d; } });
    Object.assign(job, { status: "done", finishedAt: new Date().toISOString(), results, summary: Q.summarize(results) });
  })().catch((e) => Object.assign(job, { status: "error", error: e.message }));
  return id;
}
function aiEvalStatus(id) {
  const j = _aiEval.get(id);
  if (!j) throw Object.assign(new Error("No such run"), { status: 404 });
  return j;
}
const _quality = { running: null, progress: {} };
/** Run every cluster (hub). Results become one record per cluster in the history. */
function qualityFleetRun({ by = "schedule", only = null } = {}) {
  if (_quality.running) return _quality.running;
  _quality.running = (async () => {
    const Q = await import("./services/ai-quality.js");
    const out = [];
    for (const c of graphClusters()) {
      if (only && !sameCluster(c.name, only)) continue; // "Run now" runs the chosen cluster
      _quality.progress[c.name] = { status: "starting" };
      try {
        const custom = await Q.customQuestions(c.name);
        const { id } = await qualityCall(c.name, "POST", "/api/ai-eval/run", { custom });
        let job;
        for (let i = 0; i < 360; i++) { // up to an hour per cluster
          await new Promise((r) => setTimeout(r, 10_000));
          job = await qualityCall(c.name, "GET", `/api/ai-eval/run/${id}`);
          _quality.progress[c.name] = { status: job.status, done: job.done, total: job.total };
          if (job.status !== "running") break;
        }
        if (job?.status !== "done") throw new Error(job?.error || "did not finish");
        const rec = { id: `${c.name}-${job.id}`, cluster: c.name, at: job.finishedAt, by, summary: job.summary, results: job.results };
        await Q.saveRun(rec);
        out.push({ cluster: c.name, accuracy: job.summary.accuracy });
        _quality.progress[c.name] = { status: "done", accuracy: job.summary.accuracy };
      } catch (e) {
        _quality.progress[c.name] = { status: "error", error: e.message };
        out.push({ cluster: c.name, error: e.message });
      }
    }
    return out;
  })().finally(() => { _quality.lastAt = new Date().toISOString(); _quality.running = null; });
  return _quality.running;
}

/** Traffic CSV: source,destination,bytes (a header row is skipped; extra columns are ignored). */
function parseFlowCsv(text = "") {
  const rows = [];
  for (const line of String(text).split(/\r?\n/).slice(0, 200_001)) {
    const c = line.split(/[,;\t]/).map((x) => x.trim().replace(/^"|"$/g, ""));
    if (c.length < 3) continue;
    const bytes = Number(c[2]);
    if (!Number.isFinite(bytes)) continue; // header or bad row
    rows.push({ src: c[0], dst: c[1], bytes });
  }
  return rows;
}

// MCP server version — used for drift detection across clusters
const _MCP_PKG_VERSION = (() => {
  try { return JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8")).version; }
  catch { return "1.0.0"; }
})();
const _MCP_BUILD_HASH = process.env.BUILD_HASH || createHash("sha256").update(String(process.pid) + process.cwd()).digest("hex").slice(0, 8);
const _MCP_STARTED_AT = new Date().toISOString();
const MCP_VERSION = `${_MCP_PKG_VERSION}+${_MCP_BUILD_HASH}`;

// Wire ocpGet() bridge routing → remote agent api_get tool. This lets the
// existing preflight/upgrade/CR logic run against remote clusters unchanged.
setBridgeInvoker(async (cluster, path, opts = {}) => {
  const r = await invokeAgentTool(cluster, "api_get", { path, asText: !!opts.asText }, 15000);
  if (!r || !r.success) {
    throw new Error(r?.error || `Bridge api_get failed for ${path}`);
  }
  return r.data;
});

async function detectCLI() {
  for (const cmd of ["oc", "kubectl"]) {
    try { await runExec("which", [cmd]); return cmd; }
    catch { /* try next */ }
  }
  throw new Error("Neither oc nor kubectl found");
}

function runExec(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 30000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve((stdout || "").trim());
    });
  });
}

/**
 * Find an existing cluster entry by name (case-insensitive) or API URL.
 * Returns the Map key if found, null otherwise.
 */
function findClusterKey(name, apiUrl) {
  if (_connectedAgents.has(name)) return name;
  const nameLower = (name || "").toLowerCase();
  for (const [key, agent] of _connectedAgents) {
    if (key.toLowerCase() === nameLower) return key;
    if ((agent.clusterName || "").toLowerCase() === nameLower) return key;
    if (apiUrl && agent.apiUrl && agent.apiUrl === apiUrl) return key;
  }
  return null;
}

/** Persist the connected-agents map to the kv_store table. */
async function saveClustersToDB() {
  if (!(await dbEnabled())) return;
  try {
    const obj = Object.fromEntries(_connectedAgents);
    await dbQuery(
      `INSERT INTO kv_store (key, value, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
      ["connected_clusters", JSON.stringify(obj)]
    );
  } catch (err) {
    console.warn("[hub] Failed to persist clusters to DB:", err.message);
  }
}

/** Load previously registered clusters from the kv_store table on startup. */
async function loadClustersFromDB() {
  if (!(await dbEnabled())) return;
  try {
    const result = await dbQuery(
      "SELECT value FROM kv_store WHERE key = $1",
      ["connected_clusters"]
    );
    if (result?.rows?.length) {
      const obj = typeof result.rows[0].value === "string"
        ? JSON.parse(result.rows[0].value)
        : result.rows[0].value;
      for (const [name, agent] of Object.entries(obj)) {
        if (!_connectedAgents.has(name)) {
          _connectedAgents.set(name, agent);
        }
      }
      if (_connectedAgents.size > 0) {
        console.log(`[startup] Restored ${_connectedAgents.size} cluster registrations from DB`);
      }

      // Rebuild the in-memory spoke registry (_spokes) from the persisted
      // cluster data. _spokes lives only in memory and is otherwise wiped on
      // every hub restart/redeploy — which silently drops the LIVE hub->spoke
      // proxy and makes dashboards fall back to the stale agent-cache path
      // ("... not available from this agent"). Restoring it here keeps spoke
      // clusters fully live across hub restarts without waiting for the spoke
      // to re-register on its next heartbeat.
      let restoredSpokes = 0;
      for (const [name, agent] of _connectedAgents) {
        if (agent && agent.source === "spoke" && agent.spokeUrl && !hasSpoke(name)) {
          registerSpoke(name, agent.spokeUrl, {
            platform: agent.platform,
            version: agent.version,
          });
          restoredSpokes++;
        }
      }
      if (restoredSpokes > 0) {
        console.log(`[startup] Restored ${restoredSpokes} spoke proxy registration(s) from DB`);
      }
    }
  } catch (err) {
    console.warn("[hub] Failed to load clusters from DB:", err.message);
  }
}

/**
 * Probe every spoke restored from the DB and remove entries whose pod is
 * not actually running.  Runs once at startup so stale registrations from
 * a previous deployment don't show as ghost cluster cards.
 */
async function pruneUnreachableSpokes() {
  const toRemove = [];
  for (const [name, agent] of _connectedAgents) {
    if (!agent?.spokeUrl) continue;
    try {
      const resp = await fedFetch(`${agent.spokeUrl}/healthz`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) toRemove.push(name);
    } catch {
      toRemove.push(name);
    }
  }
  for (const name of toRemove) {
    _connectedAgents.delete(name);
    unregisterSpoke(name);
    if (CLUSTER_STORE_ENABLED) deleteClusterSnapshot(name).catch(() => {});
    console.log(`[startup] Pruned unreachable cluster "${name}" — spoke pod not running`);
  }
  if (toRemove.length > 0) {
    saveClustersToDB().catch(() => {});
  }
}

/**
 * Persist the local (hub-cluster) MCP agent registration. Unlike remote
 * clusters it never enters _connectedAgents (no separate card), so without
 * this a control-plane restart silently dropped it and the picker showed
 * "agent not deployed" until the agent's next heartbeat re-registered it.
 */
async function saveHubAgentSpoke(info) {
  if (!(await dbEnabled())) return;
  try {
    await dbQuery(
      `INSERT INTO kv_store (key, value, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
      ["hub_agent_spoke", JSON.stringify({ ...info, registeredAt: new Date().toISOString() })]
    );
  } catch (err) {
    console.warn("[hub] Failed to persist local MCP agent registration:", err.message);
  }
}

/** Restore the local MCP agent registration on startup (probe before trusting). */
async function restoreHubAgentSpoke() {
  if (!(await dbEnabled()) || hasSpoke(HUB_AGENT_CLUSTER)) return;
  try {
    const result = await dbQuery("SELECT value FROM kv_store WHERE key = $1", ["hub_agent_spoke"]);
    if (!result?.rows?.length) return;
    const info = typeof result.rows[0].value === "string"
      ? JSON.parse(result.rows[0].value)
      : result.rows[0].value;
    if (!info?.spokeUrl) return;
    try {
      const resp = await fedFetch(`${info.spokeUrl}/healthz`, { signal: AbortSignal.timeout(5000) });
      if (resp.ok) {
        registerSpoke(HUB_AGENT_CLUSTER, info.spokeUrl, { platform: info.platform });
        console.log(`[startup] Restored local MCP agent registration: ${info.spokeUrl}`);
      } else {
        console.warn(`[startup] Local MCP agent at ${info.spokeUrl} returned ${resp.status} — waiting for its heartbeat`);
      }
    } catch (err) {
      console.warn(`[startup] Local MCP agent at ${info.spokeUrl} unreachable — waiting for its heartbeat`);
    }
  } catch (err) {
    console.warn("[hub] Failed to restore local MCP agent registration:", err.message);
  }
}

/**
 * Fetch cluster summary from a spoke MCP server (version, nodes, pods)
 * and populate _connectedAgents so the dashboard card shows real data.
 */
async function fetchSpokeSummary(clusterName, spokeUrl) {
  try {
    // A large cluster (thousands of pods, e.g. with OpenShift AI) can take a while to summarise.
    const pending = _connectedAgents.get(clusterName);
    if (pending) pending._summaryFetchedAt = Date.now();
    const resp = await fedFetch(`${spokeUrl}/api/cluster/summary`, {
      signal: AbortSignal.timeout(20000),
    });
    if (!resp.ok) return;
    const data = await resp.json();

    const agent = _connectedAgents.get(clusterName);
    if (!agent) return;

    const isOCP = !!data.isOpenShift;
    agent.lastReport = {
      openshiftVersion: isOCP ? (data.cluster?.version || "") : "",
      kubernetesVersion: data.cluster?.kubernetesVersion || data.cluster?.version || "",
      clusterHealth: { status: data.cluster?.health || "healthy" },
      nodes: { ready: data.nodes?.ready || 0, total: data.nodes?.total || 0 },
      pods: { running: data.pods?.running || 0, total: data.pods?.total || 0 },
      clusterOperators: data.operators || {},
      namespaces: data.namespaces || { total: 0 },
      resourceSummary: {
        totalCPU: data.nodes?.totalCPU || 0,
        totalMemoryGi: data.nodes?.totalMemGi || 0,
      },
      // CPU / GPU for the cluster card — absent from spokes on an older image.
      compute: data.compute || null,
    };
    agent.platform = data.platform || agent.platform;
    _connectedAgents.set(clusterName, agent);
    saveClustersToDB().catch(() => {});
    console.log(`[hub] Fetched summary from spoke "${clusterName}": ${agent.lastReport.nodes.ready} nodes, ${agent.lastReport.pods.running} pods`);
  } catch (err) {
    console.warn(`[hub] Could not fetch summary from spoke "${clusterName}": ${err.message}`);
  }
}

/**
 * Build the desired ClusterRole rules for a given platform.
 * This is the single source of truth for agent RBAC — the agent
 * fetches this and patches its own ClusterRole to match.
 */
function buildDesiredRBACRules(platform, withActions = false) {
  const rules = [
    { apiGroups: [""], resources: ["pods", "pods/log", "nodes", "services", "events", "namespaces", "configmaps", "persistentvolumeclaims", "endpoints", "replicationcontrollers", "serviceaccounts", "resourcequotas", "limitranges"], verbs: ["get", "list", "watch"] },
    { apiGroups: ["apps"], resources: ["deployments", "statefulsets", "daemonsets", "replicasets"], verbs: ["get", "list", "watch"] },
    // Self-redeploy — agent patches its own Deployment for rollout restart
    { apiGroups: ["apps"], resources: ["deployments"], resourceNames: ["tcs-agentic-ai"], verbs: ["patch"] },
    { apiGroups: ["batch"], resources: ["jobs", "cronjobs"], verbs: ["get", "list", "watch"] },
    { apiGroups: ["networking.k8s.io"], resources: ["ingresses", "networkpolicies"], verbs: ["get", "list", "watch"] },
    { apiGroups: ["metrics.k8s.io"], resources: ["pods", "nodes"], verbs: ["get", "list"] },
    { apiGroups: ["storage.k8s.io"], resources: ["storageclasses", "volumeattachments"], verbs: ["get", "list", "watch"] },
    { apiGroups: ["autoscaling"], resources: ["horizontalpodautoscalers"], verbs: ["get", "list", "watch"] },
    { apiGroups: ["policy"], resources: ["poddisruptionbudgets"], verbs: ["get", "list", "watch"] },
    // RBAC audit + self-update for the agent's own ClusterRole
    { apiGroups: ["rbac.authorization.k8s.io"], resources: ["clusterroles", "clusterrolebindings", "roles", "rolebindings"], verbs: ["get", "list"] },
    { apiGroups: ["rbac.authorization.k8s.io"], resources: ["clusterroles"], resourceNames: ["tcs-agentic-ai-role"], verbs: ["update", "patch"] },
    // GitOps — ArgoCD
    { apiGroups: ["argoproj.io"], resources: ["applications", "applicationsets"], verbs: ["get", "list"] },
    // DR — Velero/OADP
    { apiGroups: ["velero.io"], resources: ["backups", "schedules", "backupstoragelocations"], verbs: ["get", "list"] },
    // Image Vulnerabilities — Trivy
    { apiGroups: ["aquasecurity.github.io"], resources: ["vulnerabilityreports", "configauditreports"], verbs: ["get", "list"] },
  ];

  if (platform === "openshift") {
    rules.push(
      { apiGroups: ["route.openshift.io"], resources: ["routes"], verbs: ["get", "list", "watch"] },
      { apiGroups: ["apps.openshift.io"], resources: ["deploymentconfigs"], verbs: ["get", "list", "watch"] },
      { apiGroups: ["project.openshift.io"], resources: ["projects"], verbs: ["get", "list"] },
      { apiGroups: ["config.openshift.io"], resources: ["clusterversions", "clusteroperators", "infrastructures"], verbs: ["get", "list"] },
      { apiGroups: ["machine.openshift.io"], resources: ["machines", "machinesets"], verbs: ["get", "list"] },
      { apiGroups: ["security.openshift.io"], resources: ["securitycontextconstraints"], verbs: ["get", "list"] },
      { apiGroups: ["secscan.quay.redhat.com"], resources: ["imagemanifestvulns"], verbs: ["get", "list"] },
    );
  }
  if (platform === "rancher") {
    rules.push(
      { apiGroups: ["management.cattle.io"], resources: ["clusters", "nodes"], verbs: ["get", "list", "watch"] },
      { apiGroups: ["fleet.cattle.io"], resources: ["bundles", "gitrepos"], verbs: ["get", "list"] },
    );
  }
  if (platform === "eks") {
    rules.push({ apiGroups: ["eks.amazonaws.com"], resources: ["*"], verbs: ["get", "list"] });
  }
  if (platform === "gke") {
    rules.push({ apiGroups: ["cloud.google.com"], resources: ["*"], verbs: ["get", "list"] });
  }

  // Opt-in remote actions — scoped write verbs for scale/restart/delete/cordon.
  // Only added when the user explicitly enables actions for this cluster.
  if (withActions) {
    rules.push(
      // Scale & rollout-restart deployments/statefulsets/daemonsets
      { apiGroups: ["apps"], resources: ["deployments", "statefulsets", "daemonsets"], verbs: ["update", "patch"] },
      { apiGroups: ["apps"], resources: ["deployments/scale", "statefulsets/scale"], verbs: ["update", "patch"] },
      // Delete (restart) pods
      { apiGroups: [""], resources: ["pods"], verbs: ["delete"] },
      // Cordon / uncordon nodes
      { apiGroups: [""], resources: ["nodes"], verbs: ["patch", "update"] },
    );
    // OpenShift cluster upgrade — patch ClusterVersion desiredUpdate
    if (platform === "openshift") {
      rules.push({ apiGroups: ["config.openshift.io"], resources: ["clusterversions"], verbs: ["patch", "update"] });
    }
  }

  return rules;
}

/**
 * Model settings as sent to cluster agents: the key stays on the hub. Agents
 * send every model call through the hub's relay, which uses the hub's own
 * settings, so they only need to know a key exists ("hub-managed").
 */
const agentLLMConfig = (cfg) => SEC.agentLLMConfig(cfg);

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

/**
 * Record an Automation Hub agent's work in the trace, so Agent Traces stops
 * being a view of chat only.
 *
 * recordTrace() had exactly one caller — chat-api.js — so a whole migration
 * wave, every app deployment and every ServiceNow fix left no span at all.
 * The panel then read "0.13 agents per query", which was not a measure of
 * anything: it counted chat turns that called no tool, and omitted the work
 * that actually called tools.
 *
 * STATE-CHANGING CALLS ONLY. The console polls plan status every few seconds
 * while a migration runs; tracing GETs would bury the real operations under
 * thousands of poll rows and make the table useless for the question it exists
 * to answer.
 *
 * Hooked on "finish" rather than wrapping the handler: these route blocks reply
 * from dozens of branches, and a wrapper around all of them is far more likely
 * to change behaviour than a listener that only reads what was sent.
 */
/**
 * Which registered agent owns which route prefix.
 *
 * Every id here must exist in src/agents/manifests/ — a span carrying an id the
 * registry does not know would appear in Agent Traces and nowhere in the
 * Governance lens, which is exactly the kind of quiet disagreement between two
 * views of the same thing that makes both untrustworthy.
 *
 * Longest prefix first: /api/migration/ must not be caught by a shorter rule.
 */
const HUB_AGENT_ROUTES = [
  ["/api/migration/",  "vm-migration",           "VM Migration Agent",            "Lifecycle"],
  ["/api/automation/", "cicd-gitops",            "CI/CD & GitOps Agent",          "Platform"],
  ["/api/servicenow/", "itsm-change-management", "ITSM & Change Management Agent", "Lifecycle"],
  ["/api/compliance/", "security-compliance",    "Security & Compliance Agent",   "Governance"],
  ["/api/rca/",        "diagnostics-healing",    "Diagnostics & Healing Agent",   "Operations"],
];

function traceHubAgent(req, res, url, agentId, agentName, category) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
  const t0 = Date.now();
  res.once("finish", () => {
    // The tail of the path is the verb — /plans/wave-3/migrate → "migrate".
    // Names are echoed back from the URL, so cap them: this string is rendered
    // in the console and stored.
    const parts = url.pathname.split("/").filter(Boolean);
    const verb = parts[parts.length - 1] || "request";
    const subject = parts.length > 3 ? decodeURIComponent(parts[parts.length - 2]).slice(0, 80) : null;
    try {
      import("./services/query-tracer.js").then(({ traceAgentOperation }) => {
        traceAgentOperation({
          agentId, agentName, category,
          operation: subject && subject !== verb ? `${verb} ${subject}` : verb,
          toolsCalled: [`${agentId}:${verb}`],
          durationMs: Date.now() - t0,
          // 2xx is the only success. A 400 that the console renders as a
          // friendly message is still an operation that did not happen.
          status: res.statusCode >= 200 && res.statusCode < 300 ? "success" : "error",
          cluster: url.searchParams.get("cluster") || "local",
        });
      }).catch(() => {});
    } catch { /* never let telemetry break the response that already went out */ }
  });
}

// ---------------------------------------------------------------------------
// Cluster Isolation Policy — validate that a cluster name is known before
// accepting it in any API request. Returns the resolved key or "local".
// Rejects unknown/arbitrary cluster names to prevent enumeration and spoofing.
// ---------------------------------------------------------------------------
function validateClusterParam(nameOrBody, url) {
  const raw = (typeof nameOrBody === "string" ? nameOrBody : null)
    || (nameOrBody?.cluster)
    || (url?.searchParams?.get("cluster"))
    || "local";
  if (!raw || raw === "local") return "local";
  const resolved = findClusterKey(raw);
  if (!resolved) return null;
  return resolved;
}

function rejectUnknownCluster(res, name) {
  sendJson(res, 404, { error: "Cluster not found" });
}

async function withClusterContext(url, handler) {
  const clusterName = url.searchParams.get("cluster");
  if (clusterName && clusterName !== "local") {
    // Try live agent bridge first (real-time data)
    if (hasActiveChannel(clusterName)) {
      const toolResult = await tryAgentBridgeTool(url.pathname, clusterName);
      if (toolResult !== null) return toolResult;
    }
    // Direct-access via stored credentials (Rancher/ArgoCD pattern)
    const { hasCredentials: _hasCreds, withClusterDirect: _withDirect } = await import("./utils/cluster-credentials.js");
    if (_hasCreds(clusterName)) {
      try {
        return await _withDirect(clusterName, handler);
      } catch (err) {
        console.error(`[hub] Direct-access to ${clusterName} failed (${err.message}), falling back to cached data`);
        return null;
      }
    }
    // Fall back to agent's stored apiUrl/token from _connectedAgents
    const resolvedKey = findClusterKey(clusterName) || clusterName;
    const agent = _connectedAgents.get(resolvedKey);
    if (!agent) {
      throw Object.assign(new Error("Cluster not found"), { status: 404 });
    }
    if (agent.apiUrl && agent.token) {
      try {
        return await withRemoteCluster(agent.apiUrl, agent.token, handler);
      } catch (proxyErr) {
        console.error(`[hub] Proxy to ${clusterName} failed (${proxyErr.message}), falling back to cached agent data`);
        return null;
      }
    }
    return null;
  }
  return handler();
}

// The Command Center's Act 3 card: the newest cluster-wide scan, summarised
// from the priority the image-vulns handler already attached to each row.
function summariseLatestScan() {
  const all = Object.values(getScanResults() || {}).sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  const rec = all.find((r) => r.namespace === "all") || all[0];
  if (!rec) return null;
  const rows = rec.results || [];
  const kev = new Set();
  for (const r of rows) for (const v of (r.vulnerabilities || [])) if (v.kev) kev.add(v.id);
  const ranked = rows.filter((r) => r.priority).sort((a, b) => (b.priority.score || 0) - (a.priority.score || 0));
  const top = ranked[0];
  return {
    timestamp: rec.timestamp, namespace: rec.namespace || null, images: rows.length, live: rows.filter((r) => r.source !== "static").length,
    fixNow: rows.filter((r) => r.priority?.tier === "fix-now").length, kevCves: kev.size,
    top: top ? { image: top.image, namespace: top.namespace, tier: top.priority.tier, score: top.priority.score, critical: top.critical, high: top.high,
      kev: (top.vulnerabilities || []).filter((v) => v.kev).map((v) => v.id).slice(0, 6) } : null,
  };
}

// The Private AI Operations Center reaches its GPU cluster with the access
// saved in Settings → Private AI when there is one (read + write), otherwise
// the way the rest of the platform does. Background steps started inside fn
// (RCA, rollback, verification) inherit the same connection.
async function privateAiRun(cluster, fn) {
  if (cluster && cluster !== "local") {
    const { getClusterAccess } = await import("./services/private-ai/settings.js");
    const a = getClusterAccess(cluster);
    if (a) return withRemoteCluster(a.apiUrl, a.token, fn, { ca: a.caCert });
  }
  return runForClusterCtx(cluster, fn);
}

// ── Vulnerability remediation: cluster context + the server's own scan ──
// Background steps (gate polling, rollout watch, verification) run outside a
// request, so they reach the record's cluster the same way a request would.
async function runForClusterCtx(cluster, fn) {
  if (!cluster || cluster === "local") return fn();
  const out = await withClusterContext(new URL(`http://hub/__remediation?cluster=${encodeURIComponent(cluster)}`), fn);
  if (out === null) throw Object.assign(new Error(`Cluster ${cluster} is not reachable for remediation`), { status: 502 });
  return out;
}

// The CVE list a remediation works from is always the server's scan, never
// one sent by the browser.
async function remediationScanFor(cluster, namespace, image) {
  if (!namespace || !image) throw Object.assign(new Error("image and namespace are required"), { status: 400 });
  const { sameRepoTag } = await import("./services/image-verify.js");
  return runForClusterCtx(cluster, async () => {
    const rec = await runImageScan(namespace);
    const row = (rec.results || []).find((r) => r.image === image || sameRepoTag(r.image, image));
    if (!row) return null;
    const kev = await getKevSet();
    const epss = await getEpssScores((row.vulnerabilities || []).map((v) => v.id)).catch(() => new Map());
    return { ...row, vulnerabilities: (row.vulnerabilities || []).map((v) => enrichVuln(v, { kev, epss })) };
  });
}

// ── Async fix-verification jobs ──────────────────────────────────────────
// Production pattern: /api/alerts/execute-fix applies the fix and returns
// immediately (202) with a verifyJobId; the pod-watch → incident close →
// after-metrics run in the BACKGROUND and are stored here; the UI polls
// /api/alerts/fix-status?jobId=… for progress. Keeps long remediations off
// the request path so a slow rollout never trips a route/proxy timeout.
const _verifyJobs = new Map();
const VERIFY_JOB_TTL_MS = 15 * 60 * 1000;
function setVerifyJob(id, patch) {
  const prev = _verifyJobs.get(id) || {};
  _verifyJobs.set(id, { ...prev, ...patch, updatedAt: Date.now() });
  if (_verifyJobs.size > 300) {
    const now = Date.now();
    for (const [k, v] of _verifyJobs) if (now - (v.updatedAt || 0) > VERIFY_JOB_TTL_MS) _verifyJobs.delete(k);
  }
}

/**
 * Try to invoke a tool on a remote agent via the SSE bridge.
 * Maps API endpoint paths to agent tool names.
 * Returns the tool result data on success, or null to fall through to proxy/cache.
 */
async function tryAgentBridgeTool(pathname, clusterName) {
  const toolMap = {
    "/api/cluster/summary": "get_cluster_summary",
    "/api/nodes": "get_nodes",
    "/api/node-metrics": "get_metrics",
    "/api/pods/issues": "get_pod_issues",
    "/api/namespaces": "get_namespaces",
    "/api/cluster/operators": "get_operators",
  };
  const toolName = toolMap[pathname];
  if (!toolName) return null;
  try {
    const result = await invokeAgentTool(clusterName, toolName, {}, 12000);
    if (result && result.success) return result.data;
    return null;
  } catch {
    return null; // Fall through to cache/proxy
  }
}

const AGENT_CACHE_MAX_AGE_SEC = 300; // 5 minutes

// Phase 1: per-cluster snapshot store. When enabled, agent reports are
// persisted to PostgreSQL (one row per cluster) and hydrated on startup so the
// dashboard has warm data immediately and survives hub restarts.
// Feature-flag reversible: set CLUSTER_STORE_ENABLED=false to disable instantly.
const CLUSTER_STORE_ENABLED = process.env.CLUSTER_STORE_ENABLED !== "false";

// Fleet-wide image vulnerability aggregation. OFF by default → the Image
// Vulnerability panel behaves exactly as today (single cluster). When ON, the
// hub merges its own scan with the per-cluster image-vuln snapshots already
// reported by connected spokes (reusing the agent cache — no new cross-cluster
// scan calls), tags every finding by cluster, dedupes, and returns a `fleet`
// summary. Purely additive + reversible: set FLEET_SCAN_ENABLED=false to revert.
const FLEET_SCAN_ENABLED = process.env.FLEET_SCAN_ENABLED === "true";
const HUB_CLUSTER_NAME = process.env.HUB_CLUSTER_NAME || "hub";

// Data-plane endpoints: require a running MCP agent pod. In MCP_MODE=control
// these must NOT be served in-process — only via the spoke proxy.
const DATA_PLANE_ENDPOINTS = new Set([
  "/api/cluster/summary", "/api/cluster/info", "/api/nodes", "/api/node-metrics",
  "/api/namespaces", "/api/pods/issues", "/api/cluster/operators", "/api/alerts",
  "/api/dashboard/security", "/api/dashboard/gitops", "/api/dashboard/dr",
  "/api/dashboard/optimization", "/api/dashboard/image-vulns",
]);

const _localDashCache = new Map();
const LOCAL_CACHE_TTL_MS = 30000;
const LOCAL_CACHEABLE = new Set([
  "/api/cluster/summary", "/api/nodes", "/api/node-metrics", "/api/namespaces",
  "/api/pods/issues", "/api/cluster/operators", "/api/alerts",
  "/api/dashboard/security", "/api/dashboard/gitops", "/api/dashboard/dr",
  "/api/dashboard/optimization", "/api/dashboard/image-vulns",
]);
function getLocalCache(path) {
  const entry = _localDashCache.get(path);
  if (!entry) return null;
  if (Date.now() - entry.ts > LOCAL_CACHE_TTL_MS) { _localDashCache.delete(path); return null; }
  return entry.data;
}
function setLocalCache(path, data) {
  if (LOCAL_CACHEABLE.has(path)) _localDashCache.set(path, { data, ts: Date.now() });
}

/**
 * Return cached agent data for a given cluster and endpoint.
 * @param {string} clusterName - The cluster name from ?cluster= param
 * @param {string} endpointPath - The API endpoint path (e.g. "/api/nodes")
 * @param {object} [opts] - Options
 * @param {boolean} [opts.skipFreshnessCheck] - If true, serve data even if stale (used as fallback after proxy failure)
 */
export function getAgentCachedResponse(clusterName, endpointPath, opts = {}) {
  const resolvedKey = findClusterKey(clusterName) || clusterName;
  const agent = _connectedAgents.get(resolvedKey);
  if (!agent?.lastReport) return null;

  // Check freshness — only serve cache if report is within max age (unless skipped for fallback)
  if (!opts.skipFreshnessCheck) {
    if (agent.lastReportTime) {
      const elapsed = (Date.now() - new Date(agent.lastReportTime).getTime()) / 1000;
      if (elapsed > AGENT_CACHE_MAX_AGE_SEC) return null;
    } else {
      return null;
    }
  }

  const report = agent.lastReport;
  const stale = agent.lastReportTime
    ? ((Date.now() - new Date(agent.lastReportTime).getTime()) / 1000 > AGENT_CACHE_MAX_AGE_SEC)
    : true;
  const meta = { source: "agent-cache", lastReportTime: agent.lastReportTime, clusterName: agent.clusterName, ...(stale ? { stale: true } : {}) };

  const isOpenShift = (agent.platform || "").toLowerCase() === "openshift";
  switch (endpointPath) {
    case "/api/cluster-info": {
      const _ciDeg = report.clusterOperators?.degraded || 0;
      const _ciTot = report.nodes?.total || 0;
      const _ciRdy = report.nodes?.ready || 0;
      const _ciHealth = _ciDeg > 0 ? "degraded" : (_ciRdy < _ciTot ? "warning" : "healthy");
      return {
        version: report.openshiftVersion || report.kubernetesVersion || "unknown",
        kubernetesVersion: report.kubernetesVersion || null,
        platform: agent.platform || "kubernetes",
        isOpenShift,
        nodeCount: _ciTot,
        readyNodes: _ciRdy,
        health: _ciHealth,
        ...meta,
      };
    }

    case "/api/cluster/summary": {
      // Recompute health from operators+nodes (authoritative hub formula)
      const _degOps = report.clusterOperators?.degraded || 0;
      const _totalN = report.nodes?.total || 0;
      const _readyN = report.nodes?.ready || 0;
      const _health = _degOps > 0 ? "degraded" : (_readyN < _totalN ? "warning" : "healthy");
      return {
        platform: agent.platform || "kubernetes",
        isOpenShift,
        cluster: {
          version: report.openshiftVersion || report.kubernetesVersion || "unknown",
          kubernetesVersion: report.kubernetesVersion || null,
          health: _health,
          channel: isOpenShift ? "stable-" + (report.openshiftVersion || "").split(".").slice(0, 2).join(".") : "",
        },
        nodes: {
          total: report.nodes?.total || 0,
          ready: report.nodes?.ready || 0,
          totalCPU: report.resourceSummary?.totalCPU || 0,
          totalMemGi: report.resourceSummary?.totalMemoryGi || 0,
        },
        pods: {
          total: report.pods?.total || 0,
          running: report.pods?.running || 0,
          failed: report.pods?.failed || 0,
          pending: report.pods?.pending || 0,
        },
        namespaces: {
          total: report.namespaces?.total || 0,
          user: report.namespaces?.user || 0,
          system: report.namespaces?.system || 0,
        },
        operators: {
          total: report.clusterOperators?.total || 0,
          healthy: report.clusterOperators?.healthy || 0,
          degraded: report.clusterOperators?.degraded || 0,
          degradedNames: (report.clusterOperators?.items || []).filter(o => o.degraded).map(o => o.name),
        },
        ...meta,
      };
    }

    case "/api/nodes":
      return (report.nodes?.items || []).map(n => ({
        name: n.name,
        roles: Array.isArray(n.roles) ? n.roles : (n.roles ? [n.roles] : []),
        ready: n.ready,
        cpu: n.capacity?.cpu || String(n.cpu || "0"),
        memory: n.capacity?.memory || (n.memory ? Math.round(n.memory) + "Gi" : "0"),
        pods: 0,
        maxPods: n.maxPods || 110,
        kubeletVersion: n.kubeletVersion || "",
        osImage: n.os || n.osImage || "",
        memoryPressure: n.memoryPressure || false,
        diskPressure: n.diskPressure || false,
        pidPressure: n.pidPressure || false,
      }));

    case "/api/node-metrics":
      if (!report.metrics?.nodes) return [];
      return report.metrics.nodes.map(n => ({
        name: n.name,
        cpuUsage: n.cpuUsage || n.cpu || "0",
        cpuPercent: n.cpuPercent || 0,
        memoryUsage: n.memoryUsage || n.memory || "0",
        memoryPercent: n.memoryPercent || 0,
      }));

    case "/api/pods/issues":
      return (report.pods?.issues || []).map(i => ({
        name: i.pod || i.name,
        namespace: i.namespace,
        node: i.node || "",
        phase: i.phase || "Failed",
        podAgeHours: i.podAge || 0,
        ownerKind: i.ownerKind || "",
        ownerName: i.ownerName || "",
        issues: [{ container: i.container, reason: i.type || i.reason, restarts: i.restarts || 0, message: i.message }],
      }));

    case "/api/namespaces": {
      const podsByNs = report.pods?.byNamespace || {};
      return (report.namespaces?.items || []).map(ns => {
        const nsName = ns.name;
        const nsPods = podsByNs[nsName] || {};
        const podCount = ns.podCount || nsPods.total || 0;
        const running = ns.running || nsPods.running || 0;
        const failed = ns.failed || nsPods.failed || 0;
        const pending = ns.pending || nsPods.pending || 0;
        let health = ns.health || "idle";
        if (!ns.health && podCount > 0) {
          if (failed > 0) health = "critical";
          else if (pending > 0) health = "pending";
          else health = "healthy";
        }
        return {
          name: nsName,
          status: ns.status || "Active",
          created: ns.created || "",
          podCount,
          running,
          failed,
          pending,
          health,
        };
      });
    }

    case "/api/cluster/operators":
      return (report.clusterOperators?.items || []).map(o => ({
        name: o.name,
        version: o.version || "",
        available: o.available !== false,
        degraded: o.degraded || false,
        progressing: o.progressing || false,
        health: o.degraded ? "degraded" : (o.available !== false ? (o.progressing ? "progressing" : "available") : "unavailable"),
        message: o.message || "",
      }));

    case "/api/alerts":
      return {
        alerts: (report.events?.recent || []).map(e => ({
          source: "events",
          name: e.reason,
          severity: "warning",
          namespace: e.namespace,
          resource: e.object,
          summary: e.message,
          since: e.lastSeen,
          count: e.count || 1,
        })),
        summary: { warning: report.events?.warnings || 0, critical: 0, info: 0 },
        ...meta,
      };

    case "/api/diag":
      return {
        clusterName: agent.clusterName || resolvedKey,
        platform: agent.platform,
        status: agent.status,
        nodeCount: report.nodes?.total,
        health: (() => { const d = report.clusterOperators?.degraded || 0; const t = report.nodes?.total || 0; const r = report.nodes?.ready || 0; return d > 0 ? "Degraded" : (r < t ? "Warning" : "Healthy"); })(),
        apiServerHealthy: true,
        summary: {
          nodes: report.nodes?.total || 0,
          pods: report.pods?.total || 0,
          issues: report.pods?.issues?.length || 0,
          warnings: report.events?.warnings || 0,
        },
        ...meta,
      };

    case "/api/dashboard/security": {
      const sec = report.security;
      if (!sec || sec.available === false) {
        return { source: "agent-cache", available: false, message: "Security scan not available from this agent" };
      }
      const grade = sec.score >= 90 ? "A" : sec.score >= 80 ? "B" : sec.score >= 70 ? "C" : sec.score >= 60 ? "D" : "F";
      const sevMap = { high: "critical", medium: "warning", low: "info" };
      const summary = {
        "pod-security": { fail: (sec.privilegedPods || 0) + (sec.runAsRootPods || 0), critical: sec.privilegedPods || 0, warning: sec.runAsRootPods || 0, pass: 0 },
        "network-security": { fail: sec.hostNetworkPods || 0, critical: sec.hostNetworkPods || 0, warning: 0, pass: 0 },
        "rbac-secrets": { fail: sec.clusterAdminBindings > 1 ? sec.clusterAdminBindings - 1 : 0, critical: 0, warning: sec.clusterAdminBindings > 1 ? sec.clusterAdminBindings - 1 : 0, pass: 0 },
        "image-security": { fail: report.imageVulns?.critical || 0, critical: report.imageVulns?.critical || 0, warning: report.imageVulns?.high || 0, pass: 0 },
      };
      return {
        score: sec.score, grade, scanTime: report.timestamp,
        findings: (sec.findings || []).slice(0, 5).map(f => ({ severity: sevMap[f.severity] || "info", msg: f.title })),
        summary,
        totals: { pass: 0, fail: (sec.findings || []).length, warning: 0 },
        podCount: sec.totalWorkloadPods || 0,
        namespaceCount: Object.keys(summary).length,
        ...meta,
      };
    }

    case "/api/dashboard/gitops": {
      const g = report.gitops;
      if (!g) return { source: "agent-cache", available: false, message: "GitOps data not available from this agent" };
      if (!g.installed) return { total: 0, synced: 0, outOfSync: 0, degraded: 0, healthy: 0, apps: [], unavailable: true, ...meta };
      return {
        total: g.totalApps || 0, synced: g.synced || 0, outOfSync: g.outOfSync || 0,
        degraded: g.degraded || 0, healthy: g.healthy || 0,
        apps: (g.apps || []).slice(0, 10).map(a => ({ name: a.name, sync: a.sync, health: a.health, repo: a.repo })),
        ...meta,
      };
    }

    case "/api/dashboard/dr": {
      // A spoke agent's cached counts, scored by the SAME function the live
      // path uses (tools/velero.js). This used to be a fourth, divergent copy
      // of the scoring — and it invented a storage-location count out of the
      // schedule count (`dr.schedules > 0 ? 1 : 0`), which is a number nobody
      // measured appearing in a panel as though somebody had.
      const dr = report.dr;
      if (!dr) return { source: "agent-cache", available: false, message: "DR data not available from this agent" };

      // The spoke reports counts, not objects. Rebuild the minimum the scorer
      // needs, and tell it which facts the cache simply does not carry so it
      // does not score them as absent.
      const completedCount = dr.completed || 0;
      const failedCount = dr.failed || 0;
      const totalBackups = dr.totalBackups || 0;
      const backups = [
        ...(dr.lastBackup && completedCount > 0
          ? [{ name: String(dr.lastBackup), phase: "Completed", completionTimestamp: dr.lastBackup, startTimestamp: dr.lastBackup, expiration: "cached" }]
          : []),
        ...Array.from({ length: Math.max(0, completedCount - (dr.lastBackup ? 1 : 0)) },
          (_, i) => ({ name: `cached-completed-${i}`, phase: "Completed", completionTimestamp: dr.lastBackup || null, expiration: "cached" })),
        ...Array.from({ length: failedCount }, (_, i) => ({ name: `cached-failed-${i}`, phase: "Failed", startTimestamp: new Date().toISOString(), expiration: "cached" })),
      ];
      const scored = scoreDrReadiness({
        // undefined installed → the scorer reports unknown, which is right: a
        // cache that never said is not a cache that said no.
        installed: dr.installed === true ? true : dr.installed === false ? false : null,
        backups,
        schedules: Array.from({ length: dr.schedules || 0 }, (_, i) => ({ name: `cached-${i}`, paused: false })),
        // The spoke does not report storage locations at all. Saying so beats
        // deriving one from an unrelated count.
        locationsRead: false,
        locations: [],
      });
      const sum = scored.summary || {};
      return {
        installed: scored.installed, score: scored.score, grade: scored.grade,
        note: scored.note || scored.findings?.[0]?.message || null,
        backups: totalBackups, completed: completedCount, failed: failedCount,
        schedules: dr.schedules || 0, activeSchedules: dr.schedules || 0,
        storageLocations: null, availableLocations: null,
        lastBackup: dr.lastBackup || null,
        lastBackupAge: sum.lastSuccessfulBackupAgeDays ?? null,
        ...meta,
      };
    }

    case "/api/dashboard/optimization": {
      const opt = report.optimization;
      if (!opt || opt.available === false) {
        return { source: "agent-cache", available: false, message: "Optimization data not available from this agent" };
      }
      return {
        efficiencyScore: opt.efficiencyScore || 0,
        grade: opt.grade || "?",
        totalPods: opt.totalPods || 0,
        overProvisioned: opt.overProvisioned || 0,
        underProvisioned: opt.underProvisioned || 0,
        noLimits: opt.podsNoLimits || 0,
        noRequests: opt.podsNoRequests || 0,
        reclaimCpu: Math.round((opt.wastedCPUcores || 0) * 1000),
        reclaimMemGi: Math.round((opt.wastedMemGi || 0) * 10) / 10,
        reclaimStorageGi: 0,
        cpuHeadroom: opt.cpuHeadroom || 0,
        memHeadroom: opt.memHeadroom || 0,
        metricsAvailable: opt.metricsAvailable !== false,
        topProblems: opt.offenders || [],
        pvc: { total: 0, bound: 0, pending: 0, lost: 0, orphaned: 0, totalCapacityGi: 0, usedStorageGi: 0, allocatedUnusedGi: 0, orphanedStorageGi: 0, orphanedList: [], pvcDetails: [] },
        ...meta,
      };
    }

    case "/api/dashboard/image-vulns": {
      const iv = report.imageVulns;
      if (!iv) return { source: "agent-cache", available: false, message: "Image scan not available from this agent" };
      if (!iv.installed) {
        return { installed: false, unavailable: true, scannerType: null, riskScore: 100, grade: "A", totalImages: 0, totalVulns: 0, critical: 0, high: 0, medium: 0, low: 0, fixable: 0, maxCVSS: 0, topImages: [], compliance: {}, ageSummary: {}, ...meta };
      }
      const totalVulns = (iv.critical || 0) + (iv.high || 0) + (iv.medium || 0) + (iv.low || 0);
      // Risk score: start at 100, deduct heavily for critical/high
      let riskScore = 100 - Math.min(60, (iv.critical || 0) * 10) - Math.min(30, (iv.high || 0) * 3) - Math.min(10, (iv.medium || 0));
      riskScore = Math.max(0, riskScore);
      const grade = riskScore >= 90 ? "A" : riskScore >= 80 ? "B" : riskScore >= 70 ? "C" : riskScore >= 60 ? "D" : "F";
      return {
        installed: true, scannerType: iv.scanner,
        riskScore, grade, timestamp: report.timestamp,
        totalImages: iv.totalImages || 0, totalVulns,
        critical: iv.critical || 0, high: iv.high || 0, medium: iv.medium || 0, low: iv.low || 0,
        fixable: 0, maxCVSS: iv.critical > 0 ? 9.8 : iv.high > 0 ? 7.5 : iv.medium > 0 ? 5.0 : 0,
        topImages: (iv.images || []).slice(0, 20).map(im => ({ image: im.image, critical: im.critical || 0, high: im.high || 0, medium: im.medium || 0, cves: [] })),
        compliance: {}, ageSummary: {},
        ...meta,
      };
    }

    case "/api/dashboard/rbac": {
      const rbac = report.rbac;
      if (!rbac || rbac.available === false) {
        return { source: "agent-cache", available: false, message: "RBAC data not available from this agent" };
      }
      return {
        clusterRoleBindings: rbac.clusterRoleBindings || 0,
        clusterRoles: rbac.clusterRoles || 0,
        serviceAccounts: rbac.serviceAccounts || 0,
        clusterAdmins: rbac.clusterAdmins || [],
        ...meta,
      };
    }

    case "/api/workloads":
    case "/api/dashboard/workloads": {
      const w = report.workloads;
      if (!w) return { source: "agent-cache", available: false, message: "Workload data not available from this agent" };
      return {
        deployments: w.deployments || 0, statefulsets: w.statefulsets || 0,
        daemonsets: w.daemonsets || 0, services: w.services || 0,
        ingresses: w.ingresses || 0, routes: w.routes || 0,
        items: w.items || [],
        ...meta,
      };
    }

    default:
      return null;
  }
}

function esc(s) { return String(s || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }

function extractFromKubeconfig(raw) {
  if (!raw || typeof raw !== "string") return null;
  const t = raw.trim();
  if (!t.includes("apiVersion") || !(t.includes("clusters:") || t.includes("kind: Config"))) return null;

  let server = null, token = null;
  const lines = t.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!server && /^server:\s*.+/.test(s)) {
      server = s.replace(/^server:\s*/, "").replace(/^["']|["']$/g, "").trim();
    }
    if (!token && /^token:\s*.+/.test(s)) {
      token = s.replace(/^token:\s*/, "").replace(/^["']|["']$/g, "").trim();
    }
  }
  if (!server && !token) return null;
  return { server, token };
}

function isBlockedUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const host = u.hostname;
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
    if (host === "0.0.0.0" || host.startsWith("169.254.") || host === "metadata.google.internal") return true;
    if (/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host) && !process.env.ALLOW_PRIVATE_CLUSTER_IPS) return true;
    return false;
  } catch { return true; }
}

// TLS-tolerant fetch for cluster-facing connections (handles self-signed certs)
async function clusterFetch(url, opts = {}) {
  const { signal, headers = {} } = opts;
  const u = new URL(url);
  if (u.protocol === "https:") {
    const { default: https } = await import("node:https");
    return new Promise((resolve, reject) => {
      const reqOpts = {
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method: opts.method || "GET",
        headers,
        rejectUnauthorized: false,
        timeout: 10000,
      };
      const req = https.request(reqOpts, (res) => {
        let body = "";
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => {
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            statusText: res.statusMessage,
            text: () => Promise.resolve(body),
            json: () => Promise.resolve(JSON.parse(body)),
          });
        });
      });
      req.on("error", reject);
      req.on("timeout", () => { req.destroy(); reject(new Error("timeout")); });
      if (signal) signal.addEventListener("abort", () => { req.destroy(); reject(new Error("aborted")); }, { once: true });
      if (opts.body) req.write(opts.body);
      req.end();
    });
  }
  return fetch(url, opts);
}

function generatePreflightHTML(report, ticketNumber, fields) {
  const checks = report.checks || [];
  const ts = report.timestamp ? new Date(report.timestamp).toLocaleString() : new Date().toLocaleString();
  const fromVer = report.fromVersion || "N/A";
  const toVer = report.targetVersion || "N/A";
  const status = report.overallStatus || "UNKNOWN";
  const statusColor = status === "READY" ? "#22c55e" : status === "READY_WITH_WARNINGS" ? "#f59e0b" : "#ef4444";
  const vd = report.versionDelta || {};
  const nt = report.nodeTopology || {};

  const tdS = 'style="padding:8px 12px;border-bottom:1px solid #e5e7eb"';
  const tdSm = 'style="padding:6px 10px;border-bottom:1px solid #e5e7eb"';

  const checkRows = checks.map(c => {
    const sc = c.status === "pass" ? "#22c55e" : c.status === "warning" ? "#f59e0b" : "#ef4444";
    const icon = c.status === "pass" ? "&#x2705;" : c.status === "warning" ? "&#x26A0;&#xFE0F;" : "&#x274C;";
    return `<tr><td ${tdS}><span style="color:${sc}">${icon}</span></td><td ${tdS}><b>${esc(c.category)}</b></td><td ${tdS}>${esc(c.details)}</td><td ${tdS} style="font-size:12px;color:#6b7280">${esc(c.recommendation || "")}</td></tr>`;
  }).join("");

  const clusterOpsRows = (report.allClusterOperators || []).map(o => {
    const avail = o.available ? '<span style="color:#22c55e">&#x2705; Yes</span>' : '<span style="color:#ef4444">&#x274C; NO</span>';
    const deg = o.degraded ? '<span style="color:#ef4444">&#x274C; YES</span>' : '<span style="color:#22c55e">No</span>';
    return `<tr><td ${tdSm}>${esc(o.name)}</td><td ${tdSm}>${esc(o.version || "-")}</td><td ${tdSm}>${avail}</td><td ${tdSm}>${deg}</td></tr>`;
  }).join("");

  const olmOpsRows = (report.allOLMOperators || []).map(o => {
    const compat = o.compatible === "yes" ? '<span style="color:#22c55e">&#x2705;</span>' : o.compatible === "no" ? '<span style="color:#ef4444">&#x274C;</span>' : '<span style="color:#f59e0b">&#x2753;</span>';
    return `<tr><td ${tdSm}>${esc(o.name)}</td><td ${tdSm}>${esc(o.version || "-")}</td><td ${tdSm}>${esc(o.namespace || "-")}</td><td ${tdSm}>${esc(o.channel || o.source || "-")}</td><td ${tdSm}>${esc(o.status || "-")}</td><td ${tdSm}>${compat}</td></tr>`;
  }).join("");

  // Operator upgrade impact — operators that need action before/after upgrade
  const opsNeedingAction = (report.allOLMOperators || []).filter(o => o.compatible !== "yes");
  const degradedClusterOps = (report.allClusterOperators || []).filter(o => o.degraded || !o.available);
  const upgradeImpactRows = [
    ...degradedClusterOps.map(o => `<tr><td ${tdSm}><strong>${esc(o.name)}</strong></td><td ${tdSm}>Cluster Operator</td><td ${tdSm}>${esc(o.version || "-")}</td><td ${tdSm} style="color:#ef4444;font-weight:600">${o.degraded ? "Degraded" : "Unavailable"}</td><td ${tdSm} style="color:#ef4444">Must resolve before upgrade</td></tr>`),
    ...opsNeedingAction.map(o => {
      const iColor = o.compatible === "no" ? "#ef4444" : "#f59e0b";
      const action = o.compatible === "no" ? "Must upgrade operator first" : "Verify compatibility";
      return `<tr><td ${tdSm}><strong>${esc(o.name)}</strong></td><td ${tdSm}>OLM Operator</td><td ${tdSm}>${esc(o.version || "-")}</td><td ${tdSm} style="color:${iColor};font-weight:600">${esc(o.issue || (o.compatible === "no" ? "Incompatible" : "Unknown"))}</td><td ${tdSm} style="color:${iColor}">${action}</td></tr>`;
    }),
  ].join("");

  // Node topology table
  const nodeRows = (nt.nodeDetails || []).map(n => {
    const readyColor = n.ready ? "#22c55e" : "#ef4444";
    return `<tr><td ${tdSm}>${esc(n.name)}</td><td ${tdSm}>${esc(n.role)}</td><td ${tdSm}>${esc(n.kubeletVersion || "-")}</td><td ${tdSm}>${esc(n.osImage || "-")}</td><td ${tdSm}><span style="color:${readyColor};font-weight:600">${n.ready ? "Ready" : "NOT READY"}</span></td></tr>`;
  }).join("");

  // Feature highlights
  const featuresHTML = (vd.featureHighlights || []).map(fg => {
    const items = (fg.features || []).map(f => `<li>${esc(f)}</li>`).join("");
    return `<div style="margin-bottom:12px"><strong style="color:#1e40af">OCP ${esc(fg.version)}</strong><ul style="margin:4px 0 0 0;padding-left:20px">${items}</ul></div>`;
  }).join("");

  // API changes
  const apiRemovals = vd.apiRemovals || {};
  let apiHTML = "";
  if (apiRemovals.removed?.length > 0 || apiRemovals.deprecated?.length > 0) {
    apiHTML = `<h2>&#x1F6A8; API Changes Between Versions</h2>`;
    if (apiRemovals.removed?.length > 0) {
      apiHTML += `<h3 style="color:#ef4444;font-size:14px">Removed APIs (must migrate)</h3><table><tr><th>API Group/Version</th><th>Affected Kinds</th><th>Replacement</th></tr>`;
      apiHTML += apiRemovals.removed.map(a => `<tr><td ${tdSm} style="color:#ef4444;font-weight:600">${esc(a.api)}</td><td ${tdSm}>${esc((a.kinds || []).join(", "))}</td><td ${tdSm}>${esc(a.replacement)}</td></tr>`).join("");
      apiHTML += `</table>`;
    }
    if (apiRemovals.deprecated?.length > 0) {
      apiHTML += `<h3 style="color:#f59e0b;font-size:14px">Deprecated APIs (plan migration)</h3><table><tr><th>API</th><th>Issue</th><th>Replacement</th></tr>`;
      apiHTML += apiRemovals.deprecated.slice(0, 15).map(a => `<tr><td ${tdSm}>${esc(a.name)}</td><td ${tdSm}>${esc(a.issue || "")}</td><td ${tdSm}>${esc(a.replacement || "check docs")}</td></tr>`).join("");
      apiHTML += `</table>`;
    }
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Pre-Upgrade Assessment Report — ${esc(ticketNumber)} — OCP ${esc(fromVer)} → ${esc(toVer)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 1200px; margin: 0 auto; padding: 32px; color: #1f2937; background: #fff; line-height: 1.5; }
  h1 { font-size: 24px; margin-bottom: 4px; color: #111827; }
  h2 { font-size: 17px; margin-top: 32px; margin-bottom: 10px; border-bottom: 2px solid #2563eb; padding-bottom: 6px; color: #1e40af; }
  h3 { font-size: 14px; margin-top: 16px; margin-bottom: 6px; }
  .header-bar { background: linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%); color: #fff; padding: 24px 32px; border-radius: 12px; margin-bottom: 24px; }
  .header-bar h1 { color: #fff; margin: 0 0 8px; font-size: 22px; }
  .header-bar .meta { color: rgba(255,255,255,.8); font-size: 12px; margin: 0; }
  .meta a { color: inherit; }
  .status-badge { display: inline-block; padding: 5px 16px; border-radius: 20px; font-weight: 700; font-size: 13px; color: #fff; }
  .version-grid { display: grid; grid-template-columns: 1fr 60px 1fr; gap: 0; margin: 20px 0; align-items: center; }
  .ver-card { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 10px; padding: 18px; text-align: center; }
  .ver-card .ver-label { font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #6b7280; margin-bottom: 6px; }
  .ver-card .ver-num { font-size: 26px; font-weight: 800; color: #111827; }
  .ver-card .ver-sub { font-size: 11px; color: #6b7280; margin-top: 4px; }
  .ver-arrow { text-align: center; font-size: 28px; color: #2563eb; font-weight: 700; }
  .summary-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin: 16px 0; }
  .summary-card { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 14px 10px; text-align: center; }
  .summary-card .num { font-size: 26px; font-weight: 700; }
  .summary-card .lbl { font-size: 10px; color: #6b7280; text-transform: uppercase; letter-spacing: .5px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 16px; }
  th { text-align: left; padding: 8px 12px; background: #f0f4ff; border-bottom: 2px solid #c7d2fe; font-size: 11px; text-transform: uppercase; letter-spacing: .3px; color: #374151; }
  td { vertical-align: top; }
  .plan-section { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 10px; padding: 20px; margin: 14px 0; }
  .plan-section h3 { margin-top: 0; color: #1e40af; font-size: 14px; }
  .plan-section pre { white-space: pre-wrap; font-family: 'SFMono-Regular', Consolas, monospace; font-size: 12px; line-height: 1.6; margin: 0; color: #374151; }
  .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 12px 0; }
  .info-card { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 14px; }
  .info-card .info-label { font-size: 10px; text-transform: uppercase; letter-spacing: .5px; color: #6b7280; margin-bottom: 4px; }
  .info-card .info-value { font-size: 14px; font-weight: 600; color: #111827; }
  .footer { margin-top: 40px; padding-top: 14px; border-top: 2px solid #e5e7eb; font-size: 11px; color: #9ca3af; text-align: center; }
  @media print { body { padding: 12px; } .header-bar { break-inside: avoid; } table { page-break-inside: auto; } tr { page-break-inside: avoid; } }
</style>
</head>
<body>

<div class="header-bar">
  <h1>&#x1F6E1; OpenShift Cluster Pre-Upgrade Assessment Report</h1>
  <div class="meta">
    Change Request: <strong>${esc(ticketNumber)}</strong> &nbsp;&bull;&nbsp;
    Generated: ${esc(ts)} &nbsp;&bull;&nbsp;
    Cluster ID: ${esc(report.clusterID || "N/A")} &nbsp;&bull;&nbsp;
    Channel: ${esc(report.channel || "N/A")}
  </div>
</div>

<!-- ═══ VERSION COMPARISON ═══ -->
<h2>&#x1F504; Version Comparison</h2>
<div class="version-grid">
  <div class="ver-card">
    <div class="ver-label">Current Version</div>
    <div class="ver-num">${esc(fromVer)}</div>
    <div class="ver-sub">Kubernetes ${esc(vd.kubeFrom || "N/A")}</div>
  </div>
  <div class="ver-arrow">&rarr;</div>
  <div class="ver-card" style="border-color:#2563eb">
    <div class="ver-label" style="color:#2563eb">Target Version</div>
    <div class="ver-num" style="color:#2563eb">${esc(toVer)}</div>
    <div class="ver-sub">Kubernetes ${esc(vd.kubeTo || "N/A")}</div>
  </div>
</div>

<table style="margin:20px 0">
  <tr><th style="width:30%">Component</th><th style="width:30%">Present Version</th><th style="width:10%;text-align:center">&#x2192;</th><th style="width:30%">Requested Version</th></tr>
  <tr><td ${tdS}><strong>OpenShift Container Platform</strong></td><td ${tdS}>${esc(fromVer)}</td><td ${tdS} style="text-align:center;color:#2563eb;font-size:16px">&#x2192;</td><td ${tdS} style="font-weight:700;color:#2563eb">${esc(toVer)}</td></tr>
  <tr><td ${tdS}><strong>Kubernetes</strong></td><td ${tdS}>${esc(vd.kubeFrom || "N/A")}</td><td ${tdS} style="text-align:center;color:#2563eb;font-size:16px">&#x2192;</td><td ${tdS} style="font-weight:700">${esc(vd.kubeTo || "N/A")}</td></tr>
  <tr><td ${tdS}><strong>CRI-O Runtime</strong></td><td ${tdS}>${esc(vd.kubeFrom || "N/A")}</td><td ${tdS} style="text-align:center;color:#2563eb;font-size:16px">&#x2192;</td><td ${tdS} style="font-weight:700">${esc(vd.criO || "N/A")}</td></tr>
  <tr><td ${tdS}><strong>RHEL Base OS</strong></td><td ${tdS} colspan="3">${esc(vd.rhelBase || "RHEL CoreOS")}</td></tr>
  <tr><td ${tdS}><strong>Upgrade Type</strong></td><td ${tdS} colspan="3">${esc(report.upgradeType || "N/A")}</td></tr>
  <tr><td ${tdS}><strong>Update Channel</strong></td><td ${tdS} colspan="3">${esc(report.channel || "N/A")}</td></tr>
  <tr><td ${tdS}><strong>Cluster Nodes</strong></td><td ${tdS} colspan="3">${nt.total || 0} total (${nt.masters || 0} control-plane, ${nt.workers || 0} worker${nt.infra ? ", " + nt.infra + " infra" : ""})</td></tr>
  <tr><td ${tdS}><strong>Estimated Duration</strong></td><td ${tdS} colspan="3">${esc(vd.estimatedDuration || "~1-2 hours")}</td></tr>
  <tr><td ${tdS}><strong>Kubernetes Version Skew</strong></td><td ${tdS} colspan="3">${vd.kubeSkew || 0} minor version${(vd.kubeSkew || 0) !== 1 ? "s" : ""}</td></tr>
  <tr><td ${tdS} style="font-weight:700">Overall Readiness</td><td ${tdS} colspan="3"><span class="status-badge" style="background:${statusColor}">${esc(status)}</span></td></tr>
</table>

${upgradeImpactRows ? `<!-- ═══ UPGRADE IMPACT ═══ -->
<h2>&#x26A0;&#xFE0F; Operators Requiring Action (${degradedClusterOps.length + opsNeedingAction.length})</h2>
<table>
  <tr><th>Operator</th><th>Type</th><th>Current Version</th><th>Issue</th><th>Required Action</th></tr>
  ${upgradeImpactRows}
</table>` : ""}

<!-- ═══ WHAT'S NEW ═══ -->
${featuresHTML ? `<h2>&#x2728; What's New Between Versions</h2>${featuresHTML}` : ""}

${apiHTML}

<!-- ═══ ASSESSMENT SUMMARY ═══ -->
<h2>&#x1F4CB; Pre-Upgrade Assessment (${checks.length} Checks)</h2>
<div class="summary-grid">
  <div class="summary-card"><div class="num" style="color:#22c55e">${report.summary?.pass || 0}</div><div class="lbl">Passed</div></div>
  <div class="summary-card"><div class="num" style="color:#f59e0b">${report.summary?.warning || 0}</div><div class="lbl">Warnings</div></div>
  <div class="summary-card"><div class="num" style="color:#ef4444">${report.summary?.fail || 0}</div><div class="lbl">Failed</div></div>
  <div class="summary-card"><div class="num">${report.summary?.total || checks.length}</div><div class="lbl">Total</div></div>
  <div class="summary-card"><div class="num" style="color:${statusColor}">${status === "READY" ? "GO" : status === "READY_WITH_WARNINGS" ? "WARN" : "NO-GO"}</div><div class="lbl">Decision</div></div>
</div>

<table>
  <tr><th style="width:40px">Status</th><th style="width:180px">Category</th><th>Details</th><th style="width:240px">Recommendation</th></tr>
  ${checkRows}
</table>

<!-- ═══ CLUSTER OPERATORS ═══ -->
<h2>&#x2699; Cluster Operators (${(report.allClusterOperators || []).length})</h2>
<table>
  <tr><th>Operator</th><th>Version</th><th>Available</th><th>Degraded</th></tr>
  ${clusterOpsRows}
</table>

<!-- ═══ OLM OPERATORS ═══ -->
<h2>&#x1F4E6; Installed Operators — OLM (${(report.allOLMOperators || []).length})</h2>
${olmOpsRows ? `<table>
  <tr><th>Operator</th><th>Version</th><th>Namespace</th><th>Channel</th><th>Status</th><th>Compatible</th></tr>
  ${olmOpsRows}
</table>` : '<p style="color:#6b7280;font-style:italic">No OLM-managed operators detected.</p>'}

<!-- ═══ NODE TOPOLOGY ═══ -->
<h2>&#x1F5A5; Node Topology (${nt.total || "N/A"} nodes)</h2>
<div class="info-grid">
  <div class="info-card"><div class="info-label">Control Plane</div><div class="info-value">${nt.masters || 0} nodes</div></div>
  <div class="info-card"><div class="info-label">Worker</div><div class="info-value">${nt.workers || 0} nodes</div></div>
  ${nt.infra ? `<div class="info-card"><div class="info-label">Infrastructure</div><div class="info-value">${nt.infra} nodes</div></div>` : ""}
  <div class="info-card"><div class="info-label">Total</div><div class="info-value">${nt.total || 0} nodes</div></div>
</div>
${nodeRows ? `<table>
  <tr><th>Node Name</th><th>Role</th><th>Kubelet Version</th><th>OS Image</th><th>Status</th></tr>
  ${nodeRows}
</table>` : ""}

<!-- ═══ IMPLEMENTATION PLAN ═══ -->
${fields?.implementationPlan ? `<h2>&#x1F4DD; Implementation Plan</h2>
<div class="plan-section"><pre>${esc(fields.implementationPlan)}</pre></div>` : ""}

<!-- ═══ IMPACT ASSESSMENT ═══ -->
${fields?.impact ? `<h2>&#x1F4A5; Impact Assessment</h2>
<div class="plan-section"><pre>${esc(fields.impact)}</pre></div>` : ""}

<!-- ═══ BACKOUT PLAN ═══ -->
${fields?.rollback ? `<h2>&#x21A9; Backout / Rollback Plan</h2>
<div class="plan-section"><pre>${esc(fields.rollback)}</pre></div>` : ""}

<!-- ═══ TESTING PLAN ═══ -->
${fields?.validation ? `<h2>&#x1F9EA; Testing / Validation Plan</h2>
<div class="plan-section"><pre>${esc(fields.validation)}</pre></div>` : ""}

<!-- ═══ BUSINESS JUSTIFICATION ═══ -->
${fields?.justification ? `<h2>&#x1F4BC; Business Justification</h2>
<div class="plan-section"><pre>${esc(fields.justification)}</pre></div>` : ""}

<!-- ═══ REFERENCES ═══ -->
<h2>&#x1F517; References</h2>
<div class="info-grid">
  ${vd.releaseNotesURL ? `<div class="info-card"><div class="info-label">Release Notes</div><div class="info-value" style="font-size:12px;word-break:break-all"><a href="${esc(vd.releaseNotesURL)}" style="color:#2563eb">${esc(vd.releaseNotesURL)}</a></div></div>` : ""}
  ${vd.errataURL ? `<div class="info-card"><div class="info-label">Errata / Advisories</div><div class="info-value" style="font-size:12px;word-break:break-all"><a href="${esc(vd.errataURL)}" style="color:#2563eb">${esc(vd.errataURL)}</a></div></div>` : ""}
  <div class="info-card"><div class="info-label">OCP Life Cycle Policy</div><div class="info-value" style="font-size:12px"><a href="https://access.redhat.com/support/policy/updates/openshift" style="color:#2563eb">Red Hat OpenShift Life Cycle</a></div></div>
  <div class="info-card"><div class="info-label">Support</div><div class="info-value" style="font-size:12px"><a href="https://access.redhat.com/support/cases" style="color:#2563eb">Red Hat Support Cases</a></div></div>
</div>

<div class="footer">
  Generated by <strong>TCS Agentic AI</strong> &mdash; Enterprise Intelligence Platform &mdash; ${esc(ts)}<br>
  This report was auto-generated from a live ${checks.length}-point cluster assessment and attached to ServiceNow ${esc(ticketNumber)}.
</div>
</body>
</html>`;
}

/**
 * Parse a kubectl/oc command to extract namespace, resource name, and a
 * short summary. Used by the learning loop to associate fixes with incidents.
 */
function parseCommandTarget(command) {
  const out = { namespace: "", name: "", verb: "", resource: "", summary: "" };
  if (!command) return out;
  const tokens = String(command).trim().split(/\s+/);
  // Skip cli word
  if (tokens[0] === "kubectl" || tokens[0] === "oc") tokens.shift();
  out.verb = tokens[0] || "";
  // -n / --namespace
  for (let i = 1; i < tokens.length - 1; i++) {
    if (tokens[i] === "-n" || tokens[i] === "--namespace") {
      out.namespace = tokens[i + 1];
    }
  }
  // Resource + name = first 1-2 positional after verb
  if (out.verb === "rollout") {
    out.resource = tokens[2] || "";
    out.name = tokens[3] || "";
  } else if (out.verb === "patch" || out.verb === "delete" || out.verb === "scale" || out.verb === "describe" || out.verb === "logs") {
    out.resource = tokens[1] || (out.verb === "logs" ? "pod" : "");
    out.name = (out.verb === "logs") ? (tokens[1] || "") : (tokens[2] || "");
  }
  out.summary = `${out.verb} ${out.resource ? out.resource + "/" : ""}${out.name || ""}`.trim();
  return out;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB for file uploads

async function readRawBody(req, maxBytes = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) { req.destroy(); return reject(new Error("Upload too large")); }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseMultipart(buffer, contentType) {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^\s;]+))/);
  if (!boundaryMatch) throw new Error("No multipart boundary found");
  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const sep = Buffer.from("--" + boundary);
  const parts = [];
  let start = 0;
  while (true) {
    const idx = buffer.indexOf(sep, start);
    if (idx === -1) break;
    if (start > 0) {
      const chunk = buffer.slice(start, idx);
      const headerEnd = chunk.indexOf("\r\n\r\n");
      if (headerEnd > 0) {
        const headerStr = chunk.slice(0, headerEnd).toString();
        const body = chunk.slice(headerEnd + 4, chunk.length - 2);
        const nameMatch = headerStr.match(/name="([^"]+)"/);
        const fileMatch = headerStr.match(/filename="([^"]+)"/);
        parts.push({ name: nameMatch?.[1], filename: fileMatch?.[1], data: body, headers: headerStr });
      }
    }
    start = idx + sep.length + 2;
    if (buffer.slice(idx + sep.length, idx + sep.length + 2).toString() === "--") break;
  }
  return parts;
}

/** Read the whole request body once, then make it readable again for the handler that follows. */
function bufferRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY_BYTES) { req.destroy(); return reject(new Error("Request body too large")); } chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
function rewindRequestBody(req, buf) {
  const replay = Readable.from(buf.length ? [buf] : []);
  const BODY = new Set(["data", "end", "error", "readable"]);
  const on = req.on.bind(req), once = req.once.bind(req);
  req.on = (ev, fn) => (BODY.has(ev) ? (replay.on(ev, fn), req) : on(ev, fn));
  req.once = (ev, fn) => (BODY.has(ev) ? (replay.once(ev, fn), req) : once(ev, fn));
  req.pipe = (dest, o) => replay.pipe(dest, o);
  req[Symbol.asyncIterator] = () => replay[Symbol.asyncIterator]();
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        req.destroy();
        return reject(new Error("Request body too large"));
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

async function handleChatHistoryAPI(url, req, res) {
  if (!(await isHistoryEnabled())) {
    return sendJson(res, 503, {
      error: "Chat history is not enabled. Set DATABASE_URL to persist conversations.",
      enabled: false,
    });
  }

  // /api/chats/search?q=term&cluster=<name>
  if (url.pathname === "/api/chats/search" && req.method === "GET") {
    const q = url.searchParams.get("q") || "";
    const limit = parseInt(url.searchParams.get("limit") || "50", 10);
    const rawCluster = url.searchParams.get("cluster") || null;
    const cluster = rawCluster ? (validateClusterParam(rawCluster) || rawCluster) : null;
    const results = await searchChats(q, limit, cluster);
    return sendJson(res, 200, { results });
  }

  // /api/chats?cluster=<name>  (cluster scopes the list; "all" or omitted = all clusters)
  if (url.pathname === "/api/chats") {
    if (req.method === "GET") {
      const limit = parseInt(url.searchParams.get("limit") || "100", 10);
      const rawCluster = url.searchParams.get("cluster") || null;
      const cluster = rawCluster ? (validateClusterParam(rawCluster) || rawCluster) : null;
      const chats = await listChats(limit, cluster);
      return sendJson(res, 200, { chats });
    }
    if (req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const validatedCluster = validateClusterParam(body.cluster) || "local";
        const chat = await createChat({ id: body.id, title: body.title, cluster: validatedCluster });
        return sendJson(res, 201, chat);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: "Method not allowed" });
  }

  // /api/chats/:id
  const m = url.pathname.match(/^\/api\/chats\/([^/]+)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (req.method === "GET") {
      const chat = await getChat(id);
      if (!chat) return sendJson(res, 404, { error: "Not found" });
      return sendJson(res, 200, chat);
    }
    if (req.method === "DELETE") {
      const force = url.searchParams.get("force") === "true";
      const locked = await isLocked(id);
      if (locked && !force) {
        return sendJson(res, 423, {
          error: "Chat is locked. Pass ?force=true to delete a locked chat.",
          locked: true,
        });
      }
      const ok = await deleteChat(id);
      return sendJson(res, ok ? 200 : 404, { success: ok });
    }
    if (req.method === "PATCH") {
      try {
        const body = await readJsonBody(req);
        if (body.title) {
          const ok = await updateTitle(id, body.title);
          return sendJson(res, ok ? 200 : 404, { success: ok });
        }
        if (typeof body.starred === "boolean") {
          const ok = await updateStarred(id, body.starred);
          return sendJson(res, ok ? 200 : 404, { success: ok, starred: body.starred });
        }
        if (typeof body.locked === "boolean") {
          const ok = await updateLocked(id, body.locked);
          return sendJson(res, ok ? 200 : 404, { success: ok, locked: body.locked });
        }
        return sendJson(res, 400, { error: "No fields to update" });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: "Method not allowed" });
  }

  // /api/chats/:id/messages  (add a new message to a conversation)
  const ma = url.pathname.match(/^\/api\/chats\/([^/]+)\/messages$/);
  if (ma) {
    const chatId = decodeURIComponent(ma[1]);
    if (req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        if (Array.isArray(body.messages)) {
          const ok = await replaceAllMessages(chatId, body.messages, body.cluster);
          return sendJson(res, ok ? 200 : 400, { success: ok });
        }
        if (!body.role || !body.content) return sendJson(res, 400, { error: "role and content required" });
        const result = await addMessage(chatId, {
          role: body.role,
          content: body.content,
          html: body.html || null,
          provider: body.provider || null,
        });
        return sendJson(res, result ? 201 : 400, result || { error: "Failed to add message" });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: "Method not allowed" });
  }

  // /api/chats/:id/messages/replace  (search & replace by content substring)
  const mr = url.pathname.match(/^\/api\/chats\/([^/]+)\/messages\/replace$/);
  if (mr) {
    const chatId = decodeURIComponent(mr[1]);
    if (req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        if (!body.search || !body.content) return sendJson(res, 400, { error: "search and content required" });
        const ok = await replaceMessageContent(chatId, body.search, body.content);
        return sendJson(res, ok ? 200 : 404, { success: ok });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: "Method not allowed" });
  }

  // /api/chats/:id/messages/:msgId
  const mm = url.pathname.match(/^\/api\/chats\/([^/]+)\/messages\/(\d+)$/);
  if (mm) {
    const chatId = decodeURIComponent(mm[1]);
    const msgId = Number(mm[2]);
    if (req.method === "PATCH") {
      try {
        const body = await readJsonBody(req);
        if (!body.content) return sendJson(res, 400, { error: "content required" });
        const ok = await updateMessage(chatId, msgId, { content: body.content, html: body.html });
        return sendJson(res, ok ? 200 : 404, { success: ok });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: "Method not allowed" });
  }

  return sendJson(res, 404, { error: "Not found" });
}

// ---------------------------------------------------------------------------
// /api/cr — CR tracking API (backed by cr-tracker service)
// ---------------------------------------------------------------------------
async function handleCRTrackingAPI(url, req, res) {
  // POST /api/cr/backfill — import historical CRs from executed_actions
  if (url.pathname === "/api/cr/backfill" && req.method === "POST") {
    try {
      const result = await backfillFromAuditTrail();
      return sendJson(res, 200, result);
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // POST /api/cr/sync-all — sync all pending CRs from ServiceNow
  if (url.pathname === "/api/cr/sync-all" && req.method === "POST") {
    try {
      const results = await syncAllPendingCRs();
      return sendJson(res, 200, { results });
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // GET /api/cr/pending — list CRs with pending status
  if (url.pathname === "/api/cr/pending" && req.method === "GET") {
    try {
      const crCluster = url.searchParams.get("cluster") || undefined;
      const crs = await getPendingCRs({ cluster: crCluster });
      return sendJson(res, 200, { crs });
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // POST /api/cr/:ticketId/sync — sync a single CR from ServiceNow
  const syncMatch = url.pathname.match(/^\/api\/cr\/([^/]+)\/sync$/);
  if (syncMatch && req.method === "POST") {
    try {
      const ticketId = decodeURIComponent(syncMatch[1]);
      const result = await syncCRFromServiceNow(ticketId);
      return sendJson(res, 200, { result });
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // GET /api/cr/:ticketId — get a single CR
  const idMatch = url.pathname.match(/^\/api\/cr\/([^/]+)$/);
  if (idMatch && req.method === "GET") {
    try {
      const ticketId = decodeURIComponent(idMatch[1]);
      const cr = await getCR(ticketId);
      if (!cr) return sendJson(res, 404, { error: "CR not found" });
      return sendJson(res, 200, { cr });
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // DELETE /api/cr/:ticketId — dismiss/remove a CR
  if (idMatch && req.method === "DELETE") {
    try {
      const ticketId = decodeURIComponent(idMatch[1]);
      const permanent = url.searchParams.get("permanent") === "true";
      if (permanent) {
        const ok = await deleteCR(ticketId);
        return sendJson(res, ok ? 200 : 404, { success: ok });
      }
      const result = await dismissCR(ticketId);
      return sendJson(res, result.ok ? 200 : 404, {
        success: result.ok,
        snowCancelled: result.snowCancelled || false,
        snowError: result.snowError || null,
      });
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // PATCH /api/cr/:ticketId — update CR status
  if (idMatch && req.method === "PATCH") {
    try {
      const ticketId = decodeURIComponent(idMatch[1]);
      const body = await readJsonBody(req);
      await updateCRStatus(ticketId, body.status, {
        metadata: body.metadata || {},
        scheduledDate: body.scheduledDate || undefined,
      });
      return sendJson(res, 200, { success: true });
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // GET /api/cr — list CRs with optional filters
  if (url.pathname === "/api/cr" && req.method === "GET") {
    try {
      const status = url.searchParams.get("status") || undefined;
      const limit = parseInt(url.searchParams.get("limit") || "50", 10);
      const crCluster = url.searchParams.get("cluster") || undefined;
      const crs = await listCRs({ status, limit, cluster: crCluster });
      return sendJson(res, 200, { crs });
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  return sendJson(res, 404, { error: "Not found" });
}

// ---------------------------------------------------------------------------
// /api/actions — approval workflow for mutating operations.
// The chat handler queues pending actions; this API exposes them so the
// dashboard can list / confirm / cancel / execute.
// ---------------------------------------------------------------------------
async function handleActionsAPI(url, req, res) {
  // GET /api/actions?conversationId=...
  if (url.pathname === "/api/actions" && req.method === "GET") {
    const conversationId = url.searchParams.get("conversationId") || null;
    const limit = parseInt(url.searchParams.get("limit") || "50", 10);
    const actions = await listActions(conversationId, limit);
    return sendJson(res, 200, {
      actions,
      serviceNowEnabled: isServiceNowEnabled(),
    });
  }

  // /api/actions/:id[/<op>]
  const m = url.pathname.match(/^\/api\/actions\/([^/]+)(?:\/([a-z]+))?$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    const op = m[2] || null;

    if (!op && req.method === "GET") {
      const act = await getAction(id);
      if (!act) return sendJson(res, 404, { error: "Not found" });
      return sendJson(res, 200, { action: act });
    }

    if (op === "confirm" && req.method === "POST") {
      const r = await confirmAction(id);
      if (r.error) return sendJson(res, 400, r);
      // If auto-approved (SNOW disabled), execute right away so the user gets
      // a single round-trip confirm -> executed.
      if (r.action?.status === "approved") {
        const exec = await executeAction(id);
        return sendJson(res, 200, exec);
      }
      return sendJson(res, 200, r);
    }

    if (op === "cancel" && req.method === "POST") {
      const r = await cancelAction(id);
      if (r.error) return sendJson(res, 400, r);
      return sendJson(res, 200, r);
    }

    if (op === "execute" && req.method === "POST") {
      const r = await executeAction(id);
      if (r.error) return sendJson(res, 400, r);
      return sendJson(res, 200, r);
    }

    if (op === "refresh" && req.method === "POST") {
      const r = await refreshFromServiceNow(id);
      if (r.error) return sendJson(res, 400, r);
      return sendJson(res, 200, r);
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  }

  return sendJson(res, 404, { error: "Not found" });
}

async function startSSE() {
  const PORT = parseInt(process.env.MCP_SERVER_PORT, 10) || 3000;

  // Load configuration, safety flags, and multi-cluster context
  try { loadConfig(); } catch (e) { console.warn("[startup] config load:", e.message); }
  initSafety();
  initTelemetry();
  console.log(`[startup] access level: ${getAccessLevel()}`);
  console.log(`[startup] ${getComponentSummary()}`);
  try { await loadKubeconfig(); } catch (e) { console.warn("[startup] kubeconfig:", e.message); }

  // Initialize optional persistence layers (graceful fallback if not configured)
  await Promise.all([initDb(), initCache()]);

  // Detect Kubernetes platform (OpenShift, EKS, AKS, GKE, vanilla K8s)
  try { await initPlatform({ ocpGet, ocpPost, ocpPatch, ocpDelete, ocpFetch }); console.error("[platform] Detected:", getPlatform()); } catch(e) { console.error("[platform] Detection failed, defaulting to kubernetes"); }

  // Pre-populate cluster digest for faster first chat response
  try {
    const cv = await ocpGet("/apis/config.openshift.io/v1/clusterversions/version").catch(() => null);
    const nodes = await ocpGet("/api/v1/nodes").catch(() => null);
    const ver = cv?.status?.desired?.version || (await ocpGet("/version").catch(() => ({}))).gitVersion;
    updateClusterDigest({
      cluster: "local",
      version: ver,
      channel: cv?.spec?.channel,
      platform: getPlatform() || "kubernetes",
      nodeCount: nodes?.items?.length,
      readyNodes: nodes?.items?.filter((n) => (n.status?.conditions || []).some((c) => c.type === "Ready" && c.status === "True")).length,
    });
    console.error("[startup] Cluster digest pre-populated");
  } catch (e) { console.error("[startup] Cluster digest pre-populate skipped:", e.message); }

  // Initialize MCP Hub — load saved server configs and auto-reconnect
  try {
    await hubLoadAndReconnect();
    console.log(`[startup] MCP Hub initialized — ${hubGetToolCount()} tools available`);
  } catch (err) {
    console.warn("[startup] MCP Hub init:", err.message);
  }

  // Restore tracked namespaces from ConfigMap / DB before starting monitors
  try {
    await initTrackedNamespaces();
    const ns = getWatchedNamespaces();
    if (ns.length > 0) console.log(`[startup] Restored ${ns.length} tracked namespace(s)`);
  } catch (err) {
    console.warn("[startup] Tracked namespace restore:", err.message);
  }

  // Initialize RBAC, SLO definitions, and capacity tracking
  try {
    await loadUserRoles();
    await loadSLOs();
    await loadPolicies();
    await loadChannels();
    await initAuditLog();
    // Platform security: per-cluster credentials, one-time codes, events, the
    // hourly self-check and the optional Prisma AIRS screening (hub only).
    try {
      const SECI = await import("./services/security/core.js");
      await SECI.initSecurity();
      const AIRS = await import("./services/security/airs.js");
      await AIRS.loadAirs();
      if (MCP_MODE !== "spoke") {
        const SC = await import("./services/security/self-check.js");
        SC.scheduleSelfCheck({ port: PORT, knownClusters: securityKnownClusters });
      }
    } catch (err) {
      console.warn("[startup] Platform security init:", err.message);
    }
    await initQueryTracer();
    await initIncidentManager();
    await initChangeTimeline();
    try {
      const W = await import("./services/remediation/workflow.js");
      const snow = await import("./utils/servicenow-client.js");
      const { sameRepoTag } = await import("./services/image-verify.js");
      W.configure({
        runForCluster: runForClusterCtx,
        snow: { enabled: isServiceNowEnabled, createChangeRequest: snow.createChangeRequest, getRecord: snow.getRecord, updateRecord: snow.updateRecord, cancelChangeRequest: snow.cancelChangeRequest },
        scanNamespace: async (ns, image) => { const r = await runImageScan(ns); return (r.results || []).find((x) => x.image === image || sameRepoTag(x.image, image)) || null; },
        audit: (rec, e) => logAuditTrailEvent({
          type: "action_taken", severity: /failed|rolled-back|rejected/.test(e.to) ? "warn" : "info",
          title: `Vulnerability remediation ${rec.id}: ${e.from || "new"} → ${e.to}`,
          details: { id: rec.id, cluster: rec.cluster, image: rec.image, target: rec.target?.image || null, changeRequest: rec.changeRequest?.number || null, changes: (rec.changes || []).map((c) => c.url), note: e.note },
          namespace: rec.namespace, username: e.actor, source: "vulnerability-remediation",
        }).catch(() => {}),
      });
      W.startWorker();
    } catch (e) { console.error("[remediation] worker not started:", e.message); }
    // VM Guard: OpenShift Virtualization VMs watched from outside (config changes,
    // guest OS, end of life, optional agentless disk scans). Each process watches
    // its own cluster in the background so changes are caught between visits.
    try {
      const VG = await import("./services/vm-guard.js");
      VG.configureVmGuard({ ocp: { fetch: ocpFetch, post: ocpPost, delete: ocpDelete }, kev: getKevSet, epss: getEpssScores });
      const tick = () => VG.refresh("local", { force: true }).catch(() => {});
      const t0 = setTimeout(tick, 30_000); if (t0.unref) t0.unref();
      const t = setInterval(tick, Number(process.env.VM_GUARD_WATCH_MS) || 300_000); if (t.unref) t.unref();
    } catch (e) { console.error("[vm-guard] not started:", e.message); }
    // User & Access: who can log in where, and approved changes to it. Runs on
    // the hub, reaching each cluster the way remediation does; expired access
    // is taken away every 10 minutes.
    try {
      const UA = await import("./services/user-access.js");
      const SP = await import("./services/spoke-proxy.js");
      UA.configureUserAccess({
        run: runForClusterCtx,
        // A cluster with a spoke agent does the work itself (its own service
        // account, same code); otherwise Private AI cluster access, stored
        // credentials or the agent's API token, as the rest of the hub does.
        exec: async (cluster, op, payload, ctx) => {
          if (cluster && cluster !== "local" && MCP_MODE !== "spoke" && SP.hasSpoke(cluster)) {
            const headers = { "Content-Type": "application/json", Accept: "application/json" };
            const auth = ctx?.authorization || (process.env.USER_ACCESS_SPOKE_TOKEN ? `Bearer ${process.env.USER_ACCESS_SPOKE_TOKEN}` : "");
            if (auth) headers.Authorization = auth;
            let r;
            try { r = await SP.fedFetch(new URL(`/api/user-access/local/${op}`, SP.getSpokeUrl(cluster)).toString(), { method: "POST", headers, body: JSON.stringify(payload || {}), signal: AbortSignal.timeout(60_000) }); }
            catch (e) { throw Object.assign(new Error(`The spoke agent on ${cluster} did not answer (${e.message})`), { status: 502 }); }
            const j = await r.json().catch(() => ({}));
            if (r.status === 404 && !j.error) throw Object.assign(new Error(`The spoke agent on ${cluster} is an older version without User & Access: redeploy it`), { status: 502 });
            if (!r.ok) throw Object.assign(new Error(j.error || `The spoke agent on ${cluster} answered ${r.status}`), { status: r.status });
            return j.result;
          }
          try { return await privateAiRun(cluster, () => UA.localOp(op, payload)); }
          catch (e) {
            if (/not reachable for remediation|Cluster not found/.test(e.message)) throw Object.assign(new Error(`${cluster} has no spoke agent, Private AI access or stored credentials the hub can use to change it`), { status: 502 });
            throw e;
          }
        },
        ocp: { fetch: ocpFetch, post: ocpPost, patch: ocpPatch, delete: ocpDelete },
        audit: (title, details, username) => logAuditTrailEvent({ type: "action_taken", severity: "info", title, details, username: username || "system", source: "user-access" }).catch(() => {}),
        notify: (event) => { import("./services/notifications.js").then((NT) => NT.notify(event)).catch(() => {}); },
        snApproval: async (sysId) => {
          const SN = await import("./utils/servicenow-client.js");
          const r = (await SN.getRecord("change_request", sysId))?.result || {};
          const approval = String(r.approval || "").toLowerCase();
          return approval === "approved" ? "approved" : approval === "rejected" || String(r.state) === "4" ? "rejected" : approval || "requested";
        },
      });
      // Access insights and guardrails (hub only): usage from the audit log,
      // suggestions, risk, session alerts, HR feed, policy on every request.
      if (MCP_MODE !== "spoke") {
        const AI = await import("./services/access-insights.js");
        const { kvStore } = await import("./utils/kv-store.js");
        AI.configureAccessInsights({
          audit: AI.auditFromEnv(),
          store: kvStore,
          notify: (event) => { import("./services/notifications.js").then((NT) => NT.notify(event)).catch(() => {}); },
          auditLog: (title, details, username) => logAuditTrailEvent({ type: "action_taken", severity: "info", title, details, username: username || "system", source: "user-access" }).catch(() => {}),
          selfApproveDefault: getAuthMode() === "none" || String(process.env.USER_ACCESS_ALLOW_SELF_APPROVE).toLowerCase() === "true",
          hrFeed: process.env.ACCESS_HR_FEED_URL ? async () => {
            const r = await fetch(process.env.ACCESS_HR_FEED_URL, { headers: process.env.ACCESS_HR_FEED_TOKEN ? { Authorization: `Bearer ${process.env.ACCESS_HR_FEED_TOKEN}` } : {}, signal: AbortSignal.timeout(30_000) });
            if (!r.ok) throw new Error(`HR feed answered ${r.status}`);
            return /json/.test(r.headers.get("content-type") || "") ? r.json() : r.text();
          } : null,
        });
        UA.configureUserAccess({ policy: (q) => AI.policyHook(q) });
        // Every 30 minutes: watch logins (alerts, last seen) and refresh the
        // analysis for guardrails; every 6 hours: the HR feed.
        const clustersOf = () => String(process.env.ACCESS_INSIGHTS_CLUSTERS || "").split(",").map((x) => x.trim()).filter(Boolean);
        const lastClusters = () => AI.lastResult()?.sum?.clusters?.map((c) => c.cluster) || clustersOf();
        const watch = async () => {
          const cl = lastClusters();
          if (!cl.length) return;
          try { await AI.insights(await UA.summary(cl, null)); } catch (e) { console.error("[access-insights]", e.message); }
        };
        const w1 = setInterval(watch, Number(process.env.ACCESS_WATCH_MS) || 1_800_000); if (w1.unref) w1.unref();
        const hrT = async () => { const cl = lastClusters(); if (!cl.length) return; try { await AI.hrTick(await UA.summary(cl, null), { createRequest: UA.createRequest }); } catch (e) { console.error("[access-insights] HR:", e.message); } };
        const w2 = setInterval(hrT, Number(process.env.ACCESS_HR_TICK_MS) || 21_600_000); if (w2.unref) w2.unref();
        const w0 = setTimeout(() => { watch().then(hrT); }, 90_000); if (w0.unref) w0.unref();
      }
      if (MCP_MODE !== "spoke") {
        const t = setInterval(() => UA.expireTick().catch((e) => console.error("[user-access] expiry:", e.message)), Number(process.env.USER_ACCESS_EXPIRY_TICK_MS) || 600_000);
        if (t.unref) t.unref();
        // ServiceNow approvals: a change approved in ITSM applies its request.
        const t2 = setInterval(() => UA.serviceNowTick().catch((e) => console.error("[user-access] ServiceNow:", e.message)), Number(process.env.USER_ACCESS_SNOW_POLL_MS) || 120_000);
        if (t2.unref) t2.unref();
      }
    } catch (e) { console.error("[user-access] not started:", e.message); }
    // Fleet knowledge graph (services/knowledge-graph): each agent builds its own
    // cluster's graph; the hub pulls them into memory, PostgreSQL history and
    // (with NEO4J_URL) Neo4j. KNOWLEDGE_GRAPH=off turns it off.
    try {
      const KG = await import("./services/knowledge-graph/index.js");
      KG.configureGraph({
        ocp: { fetch: ocpFetch },
        scans: async () => Object.values(getScanResults() || {}).flatMap((r) => r?.results || []),
        kev: getKevSet,
      });
      // Keep this cluster's graph built, so Dependencies / Investigation answer at once
      // instead of waiting for a full read of the cluster (KNOWLEDGE_GRAPH_WARM_MS, default 2 min).
      if (KG.enabled() && MCP_MODE !== "control") {
        const warm = () => KG.warm("local").catch((e) => console.error("[knowledge-graph] warm:", e.message));
        const w0 = setTimeout(warm, 20_000); if (w0.unref) w0.unref();
        const w1 = setInterval(warm, Math.max(60_000, Number(process.env.KNOWLEDGE_GRAPH_WARM_MS) || 120_000)); if (w1.unref) w1.unref();
      }
      if (KG.enabled() && MCP_MODE !== "spoke") {
        KG.stores({ dbQuery: dbEnabled() ? dbQuery : null });
        const neo = KG.storeOf("neo4j");
        if (neo) neo.init().then(() => console.log("[knowledge-graph] Neo4j connected")).catch((e) => console.error("[knowledge-graph] Neo4j not reachable:", e.message));
        const every = Math.max(60_000, Number(process.env.KNOWLEDGE_GRAPH_SYNC_MS) || 900_000);
        const tick = () => graphFleetSync().catch((e) => console.error("[knowledge-graph] sync:", e.message));
        const t1 = setTimeout(tick, 90_000); if (t1.unref) t1.unref();
        const t2 = setInterval(tick, every); if (t2.unref) t2.unref();
        console.log(`[knowledge-graph] fleet sync every ${Math.round(every / 60000)} min${neo ? " · Neo4j" : ""}${dbEnabled() ? " · PostgreSQL history" : ""}`);
      }
    } catch (e) { console.error("[knowledge-graph] not started:", e.message); }
    // Auto-remediation policy: kept in the hub's store (versions, proposals, outcomes).
    try {
      const AR = await import("./services/auto-remediation.js");
      const { kvStore } = await import("./utils/kv-store.js");
      AR.configureAutoRemediation({ store: kvStore });
    } catch (e) { console.error("[auto-remediation] store not configured:", e.message); }
    // AI Operations: Start fresh records, live checks per cluster, automatic
    // expiry of stale incidents, and tickets from a previous ServiceNow instance.
    try {
      const ORCH = await import("./services/incident-orchestrator.js");
      const RS = await import("./services/ai-ops-reset.js");
      const { kvStore } = await import("./utils/kv-store.js");
      RS.configureReset({ store: kvStore });
      // Root cause engine: settings per cluster; how to reach Azure OpenAI and the private models.
      const RCAE = await import("./services/rca-engine.js");
      RCAE.configureRcaEngine({ store: kvStore });
      RCAE.setProviders({
        azure: async () => {
          const { deepTier } = await import("./services/llm.js");
          const d = deepTier();
          if (d && (String(d.provider || "").toLowerCase() === "azure" || d.azureDeployment)) return { ...d, provider: "azure" };
          const { loadStoredLLMSettings } = await import("./services/dashboard-api.js");
          const cfg = (await loadStoredLLMSettings())?.providers?.azure;
          if (!cfg?.apiKey || /^\*{2,}/.test(cfg.apiKey) || cfg.apiKey === "configured") return null;
          return { provider: "azure", apiUrl: cfg.apiUrl, apiKey: cfg.apiKey, model: cfg.model, azureDeployment: cfg.deployment, azureApiVersion: cfg.apiVersion };
        },
        privateModels: async () => (await import("./services/private-ai/router.js")).models(),
      });
      ORCH.setClusterRunner((c, fn) => withClusterContext(new URL(`http://hub/?cluster=${encodeURIComponent(c || "local")}`), fn));
      // The ServiceNow instance last seen: if it changed while the hub was down, mark the old tickets.
      const cur = ORCH.currentSnowInstance();
      const last = await kvStore.get("servicenow_instance_last").catch(() => null);
      if (cur && last?.host && last.host !== cur) {
        const n = await ORCH.markOtherInstanceTickets(last.host);
        console.log(`[servicenow] instance changed ${last.host} → ${cur}: ${n} ticket(s) from the previous instance will not be updated`);
      }
      if (cur) await kvStore.set("servicenow_instance_last", { host: cur, at: new Date().toISOString() }).catch(() => {});
      const hours = Math.max(1, Number(process.env.INCIDENT_STALE_HOURS || 24));
      const keepDays = Math.max(1, Number(process.env.INCIDENT_KEEP_CLOSED_DAYS || 7));
      const tick = async () => {
        try {
          const r = await ORCH.expireStale({ staleHours: hours, keepClosedDays: keepDays });
          if (r.cleared.length || r.archived) console.log(`[incident-expiry] ${r.cleared.length} closed (no longer on the cluster), ${r.kept.length} still there, ${r.archived} finished incident(s) archived`);
          await ORCH.purgeArchived({ days: Math.max(7, Number(process.env.INCIDENT_ARCHIVE_DAYS || 90)) });
        } catch (e) { console.error("[incident-expiry]", e.message); }
      };
      if (MCP_MODE !== "spoke") { const tp = setInterval(() => problemsAndReports().catch((e) => console.error("[problems]", e.message)), 60 * 60_000); if (tp.unref) tp.unref(); }
      if (MCP_MODE !== "spoke") {
        const ts = setInterval(() => sloAutomation().catch((e) => console.error("[slo]", e.message)), 5 * 60_000); if (ts.unref) ts.unref();
        const tsop = setInterval(() => sopSyncAll().catch((e) => console.error("[sop]", e.message)), Number(process.env.SOP_SYNC_MS) || 30 * 60_000); if (tsop.unref) tsop.unref();
        setTimeout(() => sopSyncAll().catch(() => {}), 60_000).unref?.();
        const tf = setInterval(async () => { for (const c of ["local", ...Object.keys(getAllSpokes() || {})]) await forecastTick(c).catch((e) => console.error("[forecast]", c, e.message)); }, Number(process.env.FORECAST_TICK_MS) || 10 * 60_000); if (tf.unref) tf.unref();
        const tl = setInterval(async () => { for (const c of ["local", ...Object.keys(getAllSpokes() || {})]) await learningObserve(c).catch(() => {}); }, 30 * 60_000); if (tl.unref) tl.unref();
      }
      if (String(process.env.INCIDENT_EXPIRY || "on").toLowerCase() !== "off") {
        const t = setInterval(tick, 30 * 60_000); if (t.unref) t.unref();
        setTimeout(tick, 5 * 60_000).unref?.();
        console.log(`[incident-expiry] waiting incidents re-checked after ${hours} h without activity; finished ones archived after ${keepDays} d`);
      }
    } catch (e) { console.error("[ai-ops-reset] not configured:", e.message); }
    // AI answer accuracy: history and review queue in the hub's store; nightly run.
    if (MCP_MODE !== "spoke") {
      try {
        const Q = await import("./services/ai-quality.js");
        const { kvStore } = await import("./utils/kv-store.js");
        Q.configureQuality({ store: kvStore });
        if (String(process.env.AI_QUALITY_NIGHTLY || "on").toLowerCase() !== "off") {
          const hour = Number(process.env.AI_QUALITY_HOUR ?? 1);
          const t = setInterval(async () => {
            const now = new Date();
            if (now.getHours() !== hour || _quality.running) return;
            const last = (await Q.runs())[0]?.at;
            if (last && new Date(last).toDateString() === now.toDateString()) return;
            qualityFleetRun({ by: "nightly" }).catch((e) => console.error("[ai-quality] nightly:", e.message));
          }, 15 * 60_000);
          if (t.unref) t.unref();
          console.log(`[ai-quality] nightly accuracy run at ${hour}:00 (server time)`);
        }
      } catch (e) { console.error("[ai-quality] not started:", e.message); }
    }
    // Ops Twin: what-if simulations on a live copy of this cluster (read-only).
    // DCGM power and temperature per card are optional enrichment, bounded so a
    // slow Prometheus never holds up a simulation.
    try {
      const OT = await import("./services/ops-twin.js");
      OT.configureOpsTwin({
        ocp: { fetch: ocpFetch },
        gpuTelemetry: async () => {
          const o = await Promise.race([getGpuOverview(), new Promise((r) => { const t = setTimeout(() => r(null), 4000); if (t.unref) t.unref(); })]);
          return (o?.gpus || []).map((g) => ({ uuid: g.uuid, powerW: g.powerW ?? null, tempC: g.tempC ?? null }));
        },
        // Real usage: 95th percentile over 7 days for the 200 busiest pods by
        // CPU and by memory. Optional; bounded so a slow Prometheus never holds
        // up a simulation. CPU in millicores, memory in MiB.
        usage: String(process.env.OPS_TWIN_USAGE || "true").toLowerCase() === "false" ? null : async () => {
          const PR = await import("./services/prometheus.js");
          const timeout = new Promise((r) => { const t = setTimeout(() => r(null), 6000); if (t.unref) t.unref(); });
          const q = (expr) => Promise.race([PR.promQuery(expr).catch(() => null), timeout]);
          const [cpu, mem] = await Promise.all([
            q('topk(200, quantile_over_time(0.95, sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{container!="",container!="POD"}[5m]))[7d:30m]))'),
            q('topk(200, quantile_over_time(0.95, sum by (namespace, pod) (container_memory_working_set_bytes{container!="",container!="POD"})[7d:30m]))'),
          ]);
          if (!cpu?.length && !mem?.length) return null;
          const out = {};
          for (const r of cpu || []) { const k = `${r.metric.namespace}/${r.metric.pod}`; (out[k] ||= { cpu: 0, mem: 0 }).cpu = Math.round(Number(r.value?.[1]) * 1000) || 0; }
          for (const r of mem || []) { const k = `${r.metric.namespace}/${r.metric.pod}`; (out[k] ||= { cpu: 0, mem: 0 }).mem = Math.round(Number(r.value?.[1]) / 1048576) || 0; }
          return out;
        },
        // Accuracy and resilience records: the database when there is one, else a file.
        store: {
          get: async (key) => {
            const DB = await import("./utils/db.js");
            if (await DB.isEnabled()) { const r = await DB.query("SELECT value FROM kv_store WHERE key = $1", [key]); let v = r?.rows?.[0]?.value; if (typeof v === "string") v = JSON.parse(v); return v || null; }
            const { readFile } = await import("node:fs/promises");
            try { return JSON.parse(await readFile(`${process.env.OPS_TWIN_STATE_DIR || "/data"}/mcp-${key}.json`, "utf8")); } catch { return null; }
          },
          set: async (key, value) => {
            const DB = await import("./utils/db.js");
            const json = JSON.stringify(value);
            if (await DB.isEnabled()) { await DB.query("INSERT INTO kv_store (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()", [key, json]); return; }
            const { writeFile, mkdir } = await import("node:fs/promises");
            const dir = process.env.OPS_TWIN_STATE_DIR || "/data";
            await mkdir(dir, { recursive: true }); await writeFile(`${dir}/mcp-${key}.json`, json, "utf8");
          },
        },
        notify: (event) => { import("./services/notifications.js").then((NT) => NT.notify(event)).catch(() => {}); },
      });
      // Every 6 hours: N+1 resilience score (trend, alert on a drop) and a
      // check of open predictions against what the scheduler actually did.
      const otTick = async () => {
        try { await OT.resilienceCheck("local"); } catch (e) { console.error("[ops-twin] resilience:", e.message); }
        try { await OT.verifyPredictions("local", await OT.snapshot("local", { fresh: true })); } catch (e) { console.error("[ops-twin] accuracy:", e.message); }
      };
      const ot0 = setTimeout(otTick, 120_000); if (ot0.unref) ot0.unref();
      const ot1 = setInterval(otTick, Number(process.env.OPS_TWIN_TICK_MS) || 6 * 3600_000); if (ot1.unref) ot1.unref();
    } catch (e) { console.error("[ops-twin] not started:", e.message); }
    try {
      const SC = await import("./services/private-ai/scenario.js");
      const CC = await import("./services/private-ai/command-center.js");
      const { detectIncidents } = await import("./services/incident-detector.js");
      const IO = await import("./services/incident-orchestrator.js");
      const PS = await import("./services/private-ai/settings.js");
      SC.configureScenario({ runForCluster: privateAiRun, detect: detectIncidents, promote: IO.promoteDetection, getSession: IO.getIncidentSession });
      const FYm = await import("./services/private-ai/factory.js");
      const { activeClusterContext } = await import("./utils/openshift-client.js");
      const clusterKey = () => activeClusterContext()?.apiUrl || "local";
      // ~13 Prometheus queries: read once per cluster every 10 s, shared by every panel.
      const gpuCached = () => FYm.memo(`gpu:${clusterKey()}`, 10000, () => getGpuOverview());
      const FL = await import("./services/private-ai/fleet.js");
      const RT = await import("./services/private-ai/router.js");
      const EM = await import("./services/private-ai/embeddings.js");
      const CLB = await import("./services/cluster-labels.js");
      FL.configureFleet({
        runForCluster: privateAiRun, gpu: gpuCached, ocp: { fetch: ocpFetch, post: ocpPost, patch: ocpPatch },
        preferred: () => PS.effectiveSettings().cluster, accessClusters: () => PS.accessClusters(),
        label: (c) => CLB.clusterLabels()[c] || c,
      });
      await FL.restoreFleet();
      // AI traffic, guardrail events, session, trend lines: back as they were before the restart.
      for (const m of ["router", "command-center", "factory", "scenario", "vm-batch", "catalogue", "autosleep"]) await import(`./services/private-ai/${m}.js`);
      const PST = await import("./services/private-ai/persist.js");
      const rs = await PST.restore();
      console.log(rs.restored ? `[private-ai] Restored AI traffic and Factory state from ${rs.storage} (saved ${rs.savedAt})` : `[private-ai] No saved Factory state restored${rs.reason ? ` (${rs.reason})` : ""}`);
      const flush = () => { PST.save().catch(() => {}); };
      process.once("SIGTERM", flush); process.once("SIGINT", flush);
      RT.setFleetProvider({ models: FL.fleetModels, mode: FL.routingMode, preferred: FL.preferredCluster });
      (await import("./services/llm.js")).setPrivateDefault(() => PS.effectiveSettings().routeChat && RT.models().length > 0);
      EM.setEmbedProvider(() => {
        const em = FL.fleetModels().filter((m) => m.role === "embed" && m.routing !== false && !m.stopped);
        return em.find((m) => m.cluster === FL.preferredCluster()) || em[0] || null;
      });
      const FY = await import("./services/private-ai/factory.js");
      FY.configureFactory({
        runForCluster: privateAiRun, gpu: gpuCached, clusterKey,
        fleetEmbeds: () => FL.fleetModels().filter((m) => m.role === "embed" && m.routing !== false && !m.stopped),
        prom: async (q) => (await import("./services/prometheus.js")).promQuery(q),
        promRange: async (q, start, end, step) => (await import("./services/prometheus.js")).promRange(q, start, end, step),
        ocp: { fetch: ocpFetch, patch: ocpPatch },
        heal: (c) => FL.healRoutes(c), healStatus: (c) => FL.healStatus(c),
      });
      // Repair model Routes that stopped reaching their pods, even with nobody on the Factory page.
      if ((process.env.MCP_MODE || "hub").toLowerCase() !== "spoke") {
        const t = setInterval(() => { FY.healCheck(PS.effectiveSettings().cluster).catch(() => {}); }, 120000);
        if (t.unref) t.unref();
      }
      const CAT = await import("./services/private-ai/catalogue.js");
      CAT.configureCatalogue({
        runForCluster: privateAiRun, ocp: { fetch: ocpFetch, post: ocpPost, del: ocpDelete, patch: ocpPatch },
        floor: (o) => FY.factoryState(o), discover: (c, actor) => FL.discoverModels(c, { actor }),
      });
      await CAT.restoreCatalogue();
      CC.configureCommandCenter({
        runForCluster: privateAiRun,
        gpu: gpuCached,
        scanSummary: async () => summariseLatestScan(),
        remediations: async (cluster) => (await import("./services/remediation/workflow.js")).list({ cluster }),
        clusterAccess: async (c) => (PS.getClusterAccess(c) || hasCredentials(c) ? "direct" : hasActiveChannel(c) ? "agent" : hasSpoke(c) ? "spoke" : "none"),
      });
      // Auto-sleep: stop quiet models, wake them when a request needs them (control plane only).
      const AS = await import("./services/private-ai/autosleep.js");
      const modelsNs = () => process.env.PRIVATE_AI_MODELS_NAMESPACE || "openshift-mcp";
      AS.configureAutoSleep({
        models: () => RT.models(), health: (m) => RT.checkHealth(m, { force: true }),
        known: () => FL.fleetModels(),
        // GPU cards with who holds what (HAMi), for "is there room to start this model?"
        floor: async (cluster) => (await FY.factoryState({ cluster, since: CC.sessionSince() }))?.floor?.nodes?.flatMap((n) => n.cards || []) || null,
        needMiB: (cluster, name) => privateAiRun(cluster, async () => {
          const i = await ocpFetch(`/apis/serving.kserve.io/v1beta1/namespaces/${modelsNs()}/inferenceservices/${name}`);
          const r = i?.spec?.predictor?.model?.resources || i?.spec?.predictor?.resources || {};
          return Number(r.limits?.["nvidia.com/gpumem"] || r.requests?.["nvidia.com/gpumem"]) || null;
        }),
        running: (cluster, name) => privateAiRun(cluster, async () => {
          const i = await ocpFetch(`/apis/serving.kserve.io/v1beta1/namespaces/${modelsNs()}/inferenceservices/${name}`);
          return { stopped: i?.metadata?.annotations?.["serving.kserve.io/stop"] === "true", ready: (i?.status?.conditions || []).some((c) => c.type === "Ready" && c.status === "True") };
        }),
        setRunning: async (cluster, name, run) => { const out = await FY.setModelRunning({ cluster, name, run }); await FL.markStopped(cluster, name, !run).catch(() => {}); return out; },
        preferred: () => PS.effectiveSettings().cluster,
        audit: (title, details) => logAuditTrailEvent({ type: "action_taken", severity: "info", title, details, username: "auto-sleep", source: "command-center" }).catch(() => {}),
      });
      RT.setSleepHooks({ noteUse: AS.noteUse, wakeFor: AS.wakeFor, wakeable: AS.wakeable });
      if ((process.env.MCP_MODE || "hub").toLowerCase() !== "spoke") {
        const t = setInterval(() => { AS.tick().catch((e) => console.error("[auto-sleep]", e.message)); }, Number(process.env.PRIVATE_AI_AUTOSLEEP_TICK_MS) || 60_000);
        if (t.unref) t.unref();
      }
    } catch (e) { console.error("[command-center] not configured:", e.message); }
    captureCapacitySnapshot().catch(() => {});
    setInterval(() => captureCapacitySnapshot().catch(() => {}), 3600000);
    setTimeout(() => {
      runComplianceScan().then(() => console.log("[compliance] Initial CIS scan complete")).catch(() => {});
    }, 15000);
    setInterval(() => runComplianceScan().catch(() => {}), 900000);
    // Agent health runs on its own timer. Without it the canaries, the
    // evidence-density check and the latency baselines are only evaluated
    // while somebody has the governance panel open — and a detector nobody is
    // watching is not a detector.
    const { startAgentHealthSweep } = await import("./agents/health-sweep.js");
    const sweep = startAgentHealthSweep();
    console.log(`[startup] RBAC, SLOs, policies, notifications, audit loaded; capacity (hourly), compliance (15m), agent health (${Math.round(sweep.intervalMs / 60000)}m)`);
  } catch (err) {
    console.warn("[startup] RBAC/SLO/Capacity init:", err.message);
  }

  // Initialize AI Intelligence features
  try {
    await initKnowledgeBase();
    await initLearningEngine();
    await initAutomationRules();
    startProactiveMonitor();
    console.log("[startup] AI Intelligence: proactive monitor, knowledge base, learning engine, automation rules — active");
  } catch (err) {
    console.warn("[startup] AI Intelligence init:", err.message);
  }

  // Restore registered clusters from DB, then prune any whose spoke pod is
  // no longer reachable (prevents ghost cards after a fresh management-bundle
  // deploy where the MCP agent hasn't been deployed yet).
  await loadClustersFromDB();
  await loadClusterCreds();
  await pruneUnreachableSpokes();
  // Restore this cluster's own MCP agent registration (probed before trust) —
  // otherwise a control-plane restart drops it until the agent's next heartbeat.
  await restoreHubAgentSpoke();

  // Phase 1: hydrate per-cluster snapshots so the dashboard has warm data
  // immediately after a hub restart (no waiting for the next agent report).
  if (CLUSTER_STORE_ENABLED) {
    try {
      const snapshots = await loadAllClusterSnapshots();
      let hydrated = 0;
      for (const snap of snapshots) {
        const key = findClusterKey(snap.cluster) || snap.cluster;
        const agent = _connectedAgents.get(key);
        if (!agent) continue; // skip snapshots for pruned/unregistered clusters
        // Only hydrate if we don't already have a fresher in-memory report.
        if (!agent.lastReport || !agent.lastReportTime ||
            new Date(snap.reportedAt).getTime() > new Date(agent.lastReportTime).getTime()) {
          agent.lastReport = snap.report;
          agent.lastReportTime = snap.reportedAt;
          if (!agent.platform) agent.platform = snap.platform;
          _connectedAgents.set(key, agent);
          hydrated++;
        }
      }
      if (hydrated > 0) console.log(`[startup] Hydrated ${hydrated} cluster snapshot(s) from store`);
    } catch (e) {
      console.warn("[startup] snapshot hydration failed:", e.message);
    }
  }

  // Restore ServiceNow settings from DB/file into process.env
  try {
    await restoreServiceNowSettings();
  } catch (e) { console.warn("[startup] ServiceNow settings restore:", e.message); }

  // Same for the agent's own read-only vCenter credential. Without it, tags
  // and performance history are unreadable and the assessment quietly loses
  // its grouping and its right-sizing — so it has to survive a pod restart.
  try {
    await restoreVcenterSettings();
  } catch (e) { console.warn("[startup] vCenter settings restore:", e.message); }

  // Restore incident-automation policy (autonomous on/off, ServiceNow queue,
  // chronic window, severity floor, rate limit) so operator changes made in the
  // UI survive a pod restart without touching the Deployment.
  try {
    const { restoreIncidentSettings } = await import("./services/incident-settings.js");
    await restoreIncidentSettings();
  } catch (e) { console.warn("[startup] incident settings restore:", e.message); }

  // Private AI switches set in Settings → Private AI.
  try {
    const { restorePrivateAiSettings, restoreClusterAccess } = await import("./services/private-ai/settings.js");
    await restorePrivateAiSettings();
    await restoreClusterAccess();
  } catch (e) { console.warn("[startup] private AI settings restore:", e.message); }

  // Display names shown on the cluster cards (IDs unchanged).
  try { await (await import("./services/cluster-labels.js")).restoreClusterLabels(); }
  catch (e) { console.warn("[startup] cluster labels restore:", e.message); }

  // Hydrate LLM runtime defaults from the settings store so background LLM
  // calls (upgrade analysis, proactive insights) use the same provider config
  // as chat — not stale env defaults (azure + localhost = ECONNREFUSED).
  try {
    await hydrateLLMDefaults();
  } catch (e) { console.warn("[startup] LLM defaults hydration:", e.message); }

  // Restore silenced alerts from DB
  try {
    const rows = await dbQuery("SELECT name, namespace, cluster, silenced_at, expires_at FROM silenced_alerts WHERE expires_at > NOW()");
    for (const r of (rows?.rows || [])) {
      const cl = r.cluster || "local";
      silencedAlerts.set(`${cl}|${r.name}|${r.namespace}`, {
        name: r.name, namespace: r.namespace, cluster: cl,
        silencedAt: r.silenced_at, expiresAt: r.expires_at,
      });
    }
    if (silencedAlerts.size > 0) console.log(`[startup] restored ${silencedAlerts.size} silenced alerts`);
  } catch { /* DB optional */ }

  // Start background scheduled tasks (health checks, etc.)
  try {
    startHealthCheckTask();
  } catch (err) {
    console.warn("[startup] health-check scheduler failed:", err.message);
  }

  // Periodic cluster connectivity probe — checks all registered clusters every 60s
  async function probeClusterHealth(agent) {
    if (!agent.apiUrl) return { reachable: false, error: "No API URL" };
    try {
      const resp = await clusterFetch(`${agent.apiUrl}/api/v1/namespaces?limit=1`, {
        headers: {
          ...(agent.token ? { Authorization: `Bearer ${agent.token}` } : {}),
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) {
        return { reachable: true, status: resp.status, latencyMs: 0 };
      }
      const errText = await resp.text().catch(() => "");
      if (resp.status === 401 || resp.status === 403) {
        return { reachable: true, authError: true, status: resp.status, message: errText.slice(0, 200) };
      }
      return { reachable: false, status: resp.status, message: errText.slice(0, 200) };
    } catch (err) {
      return { reachable: false, error: err.message };
    }
  }

  async function runClusterHealthProbes() {
    for (const [name, agent] of _connectedAgents) {
      // Spoke-registered clusters: probe via spokeUrl and refresh summary
      if (agent.source === "spoke" && agent.spokeUrl) {
        try {
          const resp = await fedFetch(`${agent.spokeUrl}/healthz`, { signal: AbortSignal.timeout(5000) });
          agent.lastHealthCheck = new Date().toISOString();
          if (resp.ok) {
            agent.status = "live";
            agent.lastReportTime = new Date().toISOString();
            fetchSpokeSummary(name, agent.spokeUrl).catch(() => {});
          } else {
            agent.status = "unreachable";
          }
        } catch {
          agent.status = "unreachable";
        }
        _connectedAgents.set(name, agent);
        continue;
      }

      if (!agent.apiUrl) continue;
      // Skip clusters where the agent reported recently — trust the agent
      if (agent.lastReportTime) {
        const elapsed = (Date.now() - new Date(agent.lastReportTime).getTime()) / 1000;
        if (elapsed < 300) {
          agent.status = "live";
          _connectedAgents.set(name, agent);
          continue;
        }
      }
      try {
        const result = await probeClusterHealth(agent);
        agent.lastHealthCheck = new Date().toISOString();
        agent.lastHealthResult = result;
        if (result.reachable && !result.authError) {
          agent.status = "live";
        } else if (result.reachable && result.authError) {
          agent.status = "auth-error";
        } else {
          agent.status = "unreachable";
        }
        _connectedAgents.set(name, agent);
      } catch { /* ignore probe errors */ }
    }
    saveClustersToDB().catch(() => {});
  }

  // Run probes on startup after a brief delay, then every 60s
  setTimeout(() => runClusterHealthProbes().catch(() => {}), 5000);
  setInterval(() => runClusterHealthProbes().catch(() => {}), 60000);

  // VM change-request approval reconciler. A request submitted to ServiceNow
  // outlives the browser session, so something has to notice when the CAB
  // approves it. Off unless explicitly enabled: a hub that is not the system of
  // record for provisioning should not be acting on approvals.
  if (process.env.VM_APPROVAL_RECONCILE === "true" && MCP_MODE !== "spoke") {
    const every = Math.max(60, parseInt(process.env.VM_APPROVAL_INTERVAL_SEC || "300", 10)) * 1000;
    const tick = async () => {
      try {
        const st = await import("./services/vm-request-store.js");
        const r = await st.reconcileApprovals();
        if (r.provisioned || r.rejected || r.failed) {
          console.error(`[vm-approvals] checked ${r.checked}: ${r.provisioned} provisioned, ${r.rejected} rejected, ${r.failed} failed`);
        }
      } catch (e) { console.error("[vm-approvals] reconcile failed:", e.message); }
    };
    setTimeout(tick, 30000);
    setInterval(tick, every);
    console.error(`[startup] VM approval reconciler on, every ${every / 1000}s`);
  }

  // Mode + state logging — verify at a glance whether this MCP server is the
  // stateful management plane (owns PostgreSQL/Redis) or a stateless cluster
  // agent (no DB, queries only its own cluster live).
  const _hasDB = !!(process.env.DATABASE_URL || process.env.PGUSER);
  const _hasRedis = !!process.env.REDIS_URL;
  const _stateMode = _hasDB ? "STATEFUL (owns PostgreSQL)" : "STATELESS (no database)";
  console.log(`[startup] MCP_MODE=${MCP_MODE} | ${_stateMode}${_hasRedis ? " | Redis cache" : ""}`);
  if (MCP_MODE === "control") {
    // Control plane: management routes + persistence + federation routing.
    // This cluster's data plane should be the MCP server pod deployed via
    // ./deploy/mcp/deploy.sh with --cluster-name "hub-cluster". Warn (don't
    // fail) when it hasn't registered — legacy in-process handling still works.
    setTimeout(() => {
      if (!hasSpoke(HUB_AGENT_CLUSTER)) {
        console.warn(`[startup] Control mode: local MCP server "${HUB_AGENT_CLUSTER}" not registered yet — run ./deploy/mcp/deploy.sh --cluster-name ${HUB_AGENT_CLUSTER} on this cluster; queries fall back to in-process handling until it connects`);
      } else {
        console.log(`[startup] Control mode: local MCP server "${HUB_AGENT_CLUSTER}" registered — this cluster's data plane fully delegated`);
      }
    }, 60000);
  }
  if (MCP_MODE === "spoke") {
    const hubUrl = process.env.HUB_URL || process.env.HUB_SERVER_URL;
    const clusterName = process.env.CLUSTER_NAME || "unknown";
    const platform = process.env.CLUSTER_PLATFORM || "k8s";
    const deployName = process.env.DEPLOYMENT_NAME || "agentic-ai-agent";
    const ns = process.env.MCP_NAMESPACE || "openshift-mcp";
    const internalUrl = `http://${deployName}.${ns}.svc.cluster.local:${PORT}`;

    (async () => {
      let spokeUrl = process.env.SPOKE_EXTERNAL_URL || "";
      // Auto-detect Route URL for OpenShift (hub can't resolve cross-cluster .svc.cluster.local)
      if (!spokeUrl || spokeUrl.includes(".svc.cluster.local")) {
        try {
          const { ocpFetch } = await import("./utils/openshift-client.js");
          const route = await ocpFetch(`/apis/route.openshift.io/v1/namespaces/${ns}/routes/${deployName}`);
          if (route?.spec?.host) {
            const tls = route.spec.tls ? "https" : "http";
            spokeUrl = `${tls}://${route.spec.host}`;
            console.log(`[spoke] Auto-detected Route URL: ${spokeUrl}`);
          }
        } catch {
          // Not OpenShift or Route not found — use fallback
        }
      }
      if (!spokeUrl) spokeUrl = internalUrl;

      if (hubUrl) {
        console.log(`[spoke] Registering with hub: ${hubUrl} as "${clusterName}" (${spokeUrl})`);
        startSpokeMode(hubUrl, clusterName, spokeUrl, platform).catch((e) =>
          console.error(`[spoke] Registration failed: ${e.message}`)
        );
      } else {
        console.warn("[spoke] HUB_URL not set — running in standalone mode (no federation)");
      }
    })();
  }

  // Track active transports so each SSE session gets its own MCP server
  // instance (the SDK ties one transport to one server).
  const sessions = new Map();

  // ── Launcher summary (products) ──
  // Deliberately cheap: cluster reachability from the heartbeats the hub
  // already has, and model readiness from the router's cached health checks.
  // It refreshes only while someone has the launcher open, never while the
  // Private AI page is loading, and backs off from a model read that times
  // out. LAUNCHER_SUMMARY=off keeps only the free cluster figures.
  const _summary = { at: 0, ops: null, ai: null, running: null, viewedAt: 0, aiBackoffUntil: 0 };
  let _ccBusyAt = 0;   // last time the Private AI page asked for its data
  const within = (p, ms, fallback = null) => Promise.race([p.catch(() => fallback), new Promise((r) => { const t = setTimeout(() => r(fallback), ms); if (t.unref) t.unref(); })]);
  const summaryOff = () => String(process.env.LAUNCHER_SUMMARY || "").toLowerCase() === "off";
  const opsFromHeartbeats = async () => {
    const SP = await import("./services/spoke-proxy.js");
    const spokes = SP.getAllSpokes();
    const fresh = (a) => !!(a?.lastHeartbeat && Date.now() - Date.parse(a.lastHeartbeat) < 300_000);
    const agents = [..._connectedAgents.values()].filter((a) => a.clusterName && a.clusterName !== "local" && a.clusterName !== HUB_AGENT_CLUSTER);
    const names = [...new Set([...Object.keys(spokes), ...agents.map((a) => a.clusterName)])].filter((n) => n !== "local" && n !== HUB_AGENT_CLUSTER);
    const rows = [{ cluster: "local", reachable: true }, ...names.map((n) => {
      const a = agents.find((x) => x.clusterName === n || String(x.clusterName).toLowerCase() === String(n).toLowerCase());
      return { cluster: n, reachable: fresh(a) || spokes[n]?.healthy === true };
    })];
    return { clusters: rows.length, healthy: rows.filter((r) => r.reachable).length, rows };
  };
  const refreshSummary = () => {
    if (_summary.running) return _summary.running;
    _summary.running = (async () => {
      const ops = await opsFromHeartbeats().catch(() => _summary.ops);
      let ai = _summary.ai;
      const pageBusy = Date.now() - _ccBusyAt < 15_000;
      if (!summaryOff() && !pageBusy && Date.now() >= _summary.aiBackoffUntil) {
        try {
          const CC = await import("./services/private-ai/command-center.js");
          if (!CC.commandCenterEnabled()) ai = { off: true };
          else {
            const FY = await import("./services/private-ai/factory.js");
            const FL = await import("./services/private-ai/fleet.js");
            const h = await within(FY.modelHealthSummary(), 6000, null);
            if (h) ai = { ready: h.ready, total: h.total, gpuClusters: Math.max(1, FL.fleetClusters().length) };
            else _summary.aiBackoffUntil = Date.now() + 5 * 60_000;   // slow: leave it alone for 5 minutes
          }
        } catch { /* keep the last figures */ }
      }
      _summary.ops = ops; _summary.ai = ai; _summary.at = Date.now();
    })().finally(() => { _summary.running = null; });
    return _summary.running;
  };
  const launcherSummary = async ({ fresh = false } = {}) => {
    _summary.viewedAt = Date.now();
    if (fresh) { _summary.aiBackoffUntil = 0; await within(refreshSummary(), 8000, null); }
    else if (!_summary.at) await within(refreshSummary(), 4000, null);
    else if (Date.now() - _summary.at > 60_000) refreshSummary();
    return {
      at: _summary.at ? new Date(_summary.at).toISOString() : null, ops: _summary.ops, ai: _summary.ai,
      platform: {
        clusters: _summary.ops?.clusters ?? 1,
        servicenow: !!process.env.SERVICENOW_INSTANCE,
        products: ["PRODUCT_AGENTIC_OPS", "PRODUCT_PRIVATE_AI"].filter((k) => String(process.env[k] ?? "").toLowerCase() !== "false").length,
      },
    };
  };
  if (MCP_MODE !== "spoke") {
    // Only while someone has the launcher open (asked in the last 2 minutes).
    const ts = setInterval(() => { if (Date.now() - _summary.viewedAt < 120_000) refreshSummary().catch(() => {}); }, 60_000);
    if (ts.unref) ts.unref();
  }

  const _probeState = { db: null, cache: null, at: 0, running: false };
  const httpServer = createServer(async (req, res) => withAgentContext(async () => {
   try {
    // Stash accept-encoding so downstream json() helpers can gzip responses
    res._req_accept_encoding = req.headers["accept-encoding"] || "";

    // CORS headers for browser-based clients
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept, X-Cluster-Context, X-User-Id");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url, `http://localhost:${PORT}`);

    // Auth routes (login, callback, logout, status)
    if (url.pathname.startsWith("/api/auth/")) {
      const handled = registerAuthRoutes(req, res, url);
      if (handled) return;
      // POST /api/auth/token — needs body parsing
      if (req.method === "POST" && url.pathname === "/api/auth/token") {
        const body = await readJsonBody(req);
        await handleTokenLogin(body, res);
        return;
      }
    }

    // Auth middleware — protect non-public routes
    const authOk = await authMiddleware(req, res, url);
    if (!authOk) return;

    // Agent login on a cluster's agent (Off / Monitor / Enforce, set from the hub).
    if (MCP_MODE === "spoke") {
      const { agentAuthGate } = await import("./services/security/agent-gate.js");
      if (!agentAuthGate(req, res, url)) return;
    }
    // Admin-only and agent-only routes.
    {
      const blocked = routeGuard(req, url);
      if (blocked) return sendJson(res, blocked.status, { error: blocked.error });
    }
    // Settings → Security (hub), and the code-gated credential download.
    if (url.pathname.startsWith("/api/security/")) {
      const { handleSecurityRoutes } = await import("./services/security/routes.js");
      const handled = await handleSecurityRoutes(req, res, url, {
        readJsonBody, sendJson, generateAgentYAML, checkPermission, MCP_MODE, PORT,
        hubUrlFor: (r) => process.env.HUB_EXTERNAL_URL || process.env.HUB_SERVER_URL || `${r.headers["x-forwarded-proto"] || "https"}://${r.headers.host}`,
        knownClusters: securityKnownClusters,
      });
      if (handled) return;
    }

    // Attribute Automation Hub work to the agent that did it. Registered here,
    // after auth so an unauthenticated probe is not recorded as agent activity,
    // and in one place because these routes reply from dozens of branches
    // scattered across the file. State-changing calls only — see traceHubAgent.
    for (const [prefix, id, name, cat] of HUB_AGENT_ROUTES) {
      if (url.pathname.startsWith(prefix)) {
        // The one place that can REFUSE an agent rather than report on it: a
        // quarantined agent, or one past the token budget its own manifest
        // declared with budgetAction "block". It fails OPEN on uncertainty —
        // see gatekeeper.js for why a health gate that fails closed on missing
        // telemetry is a worse outage than the fault it guards against.
        const { mayRun, refusalResponse } = await import("./agents/gatekeeper.js");
        const { getAgentById } = await import("./agents/registry.js");
        const manifest = await getAgentById(id).catch(() => null);
        const decision = await mayRun(id, manifest?.governance || null);
        if (!decision.allowed) {
          const r = refusalResponse(decision);
          sendJson(res, r.status, r.body);
          return;
        }
        traceHubAgent(req, res, url, id, name, cat);
        // Every model call made while serving this request now lands on this
        // agent, with no call site needing to know. Set here rather than passed
        // down because the route is the only place that knows, and threading it
        // through 36 call sites is the kind of change that is never finished.
        setCurrentAgent(id);
        break;
      }
    }

    // Cluster isolation: cross-check X-Cluster-Context header against query param.
    // If both are present and disagree, reject the request to prevent spoofing.
    const headerCluster = req.headers["x-cluster-context"];
    const queryCluster = url.searchParams.get("cluster");
    if (headerCluster && queryCluster && headerCluster !== "local" && queryCluster !== "local") {
      const resolvedHeader = findClusterKey(headerCluster);
      const resolvedQuery = findClusterKey(queryCluster);
      if (resolvedHeader && resolvedQuery && resolvedHeader !== resolvedQuery) {
        console.warn(`[security] Cluster context mismatch: header=${headerCluster} query=${queryCluster}`);
        return sendJson(res, 400, { error: "Cluster context mismatch" });
      }
    }

    // ── Universal cluster routing ─────────────────────────────────────────
    // When a request targets a remote cluster via ?cluster=<name>, route it:
    //   1. Spoke proxy (preferred) — same MCP server image, identical results
    //   2. Agent bridge (fallback) — lightweight agent, may produce different results
    //
    // Hub-local paths (records stored in hub PostgreSQL) are NEVER proxied —
    // the cluster param is used for DB filtering, not for routing.
    //
    // The hub cluster is "just another cluster": its own MCP server pod
    // (deployed via ./deploy/mcp/deploy.sh, registered as HUB_AGENT_CLUSTER)
    // serves explicit ?cluster=local data-plane requests through the SAME
    // spoke pipeline as every other cluster — identical code path, identical
    // answers. If not deployed/registered, falls back to in-process (legacy).
    let _reqCluster = queryCluster || headerCluster;
    if (_reqCluster === "local" && MCP_MODE !== "spoke" && hasSpoke(HUB_AGENT_CLUSTER)) {
      _reqCluster = HUB_AGENT_CLUSTER;
    }
    if (_reqCluster && _reqCluster !== "local") {
      const p = url.pathname;
      const isHubLocal =
        p.startsWith("/api/chats") ||
        // Upgrade assessments are hub records: lists, reports and downloads are read here and
        // filtered by cluster, so a spoke (on any version) never sees another cluster's list.
        // Running, re-running and raising the change still go to the cluster itself.
        // The change request is raised here too: ServiceNow is configured on the hub, not on each cluster.
        (p.startsWith("/api/upgrade/assessments") && ((req.method === "GET" && !/\/progress$/.test(p)) || req.method === "DELETE" || /\/(star|lock|change)$/.test(p))) ||
        // App templates: catalog, sources and onboarding runs are hub records; the
        // deploy itself still goes to the cluster through /api/automation/deploy.
        p.startsWith("/api/app-templates") ||
        // Certificate provider settings are hub records; inventory and requests run on the cluster.
        p.startsWith("/api/certs/providers") ||
        // Rollout records are read on the hub; hold / resume / fix run on the cluster.
        (p.startsWith("/api/rollouts") && req.method === "GET") ||
        p === "/api/chat/feedback" || p === "/api/chat/feedback/stats" ||
        p === "/api/audit" ||
        p.startsWith("/api/audit-log") || p.startsWith("/api/audit-trail") ||
        p.startsWith("/api/cr") ||
        p.startsWith("/api/incidents") ||
        p.startsWith("/api/change-timeline") ||
        p.startsWith("/api/actions") ||
        // AI Intelligence records live on the hub — except the live views each
        // cluster's own agent works out (insights, predictions, their summary).
        (p.startsWith("/api/intelligence") && !LIVE_INTEL_RE.test(p)) ||
        p.startsWith("/api/agent") ||
        p.startsWith("/api/spoke") ||
        p.startsWith("/api/hub") ||
        // Hub records: cluster display names, Private AI settings and the Factory.
        p === "/api/cluster-labels" ||
        p.startsWith("/api/private-ai") ||
        p.startsWith("/api/command-center") ||
        // VM Guard tickets are raised from the hub, where ServiceNow is configured.
        p === "/api/vm-guard/ticket" ||
        // Ops Twin change requests too: the report travels with the request.
        p === "/api/ops-twin/change" ||
        // DR failover compares two clusters, so it is worked out on the hub.
        p === "/api/ops-twin/failover" ||
        // User & Access runs on the hub and reaches each cluster itself.
        p.startsWith("/api/user-access") ||
        // The fleet knowledge graph is kept on the hub.
        p.startsWith("/api/graph-fleet") ||
        // AI answer accuracy: history and the review queue live on the hub.
        p.startsWith("/api/ai-quality") ||
        // The product list is the hub's.
        p === "/api/products" || p === "/api/products/summary" ||
        p.startsWith("/api/auth");

      // Spoke proxy: forward live-data API requests to the spoke's MCP server.
      // For hub-cluster: if the proxy fails (DNS/network), fall through to
      // local in-process handling instead of returning a 502 to the dashboard.
      if (!isHubLocal && hasSpoke(_reqCluster) && p.startsWith("/api/")) {
        const isHubProxy = _reqCluster === HUB_AGENT_CLUSTER || _reqCluster.toLowerCase() === HUB_AGENT_CLUSTER.toLowerCase();
        // Private AI chats about the hub stay in this process: the on-prem models,
        // the router and its records (Private AI Factory) live here, not in the hub agent.
        let keepHere = false;
        if (isHubProxy && req.method === "POST" && /^\/api\/chat(\/stream|\/analyze-image)?$/.test(p)) {
          const buf = await bufferRequestBody(req);
          try { keepHere = JSON.parse(buf.toString() || "{}").provider === "private"; } catch { /* not JSON: proxy as before */ }
          rewindRequestBody(req, buf);
        }
        if (keepHere) _reqCluster = "local";
        else {
          // A chat forwarded to a cluster: the hub fixes the conversation's id and cluster
          // BEFORE forwarding, so everything the cluster saves under that conversation
          // (messages, upgrade assessments, upgrade sessions) is filed under the right
          // cluster — whatever version that cluster's agent runs.
          if (req.method === "POST" && /^\/api\/chat(\/stream)?$/.test(p)) {
            const buf = await bufferRequestBody(req);
            let out = buf;
            try {
              const body = JSON.parse(buf.toString() || "{}");
              if (body && typeof body.message === "string" && body.message.trim()) {
                if (!body.conversationId && !body.chatId) body.conversationId = `conv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
                const { tagConversation } = await import("./services/chat-history.js");
                await tagConversation(body.conversationId || body.chatId, clusterKey(queryCluster || headerCluster || "local"), body.message).catch(() => {});
                out = Buffer.from(JSON.stringify(body));
              }
            } catch { /* not JSON: forward as received */ }
            rewindRequestBody(req, out);
          }
          const proxied = await proxyToSpoke(_reqCluster, req, res, url, { allowFallback: isHubProxy });
          if (proxied) return;
        }
      }
      // Direct-access: route OCP calls using stored credentials
      const { hasCredentials: _hasCreds2, getCredentials: _getCreds2 } = await import("./utils/cluster-credentials.js");
      if (!isHubLocal && _hasCreds2(_reqCluster)) {
        const _c = _getCreds2(_reqCluster);
        enterRemoteClusterDirect(_c.apiUrl, _c.token);
      }
      // Fallback: agent bridge (legacy lightweight agents)
      else if (!isHubLocal && hasActiveChannel(_reqCluster)) {
        enterRemoteClusterBridge(_reqCluster);
      }
    }

    // User management routes (after auth middleware)
    if (url.pathname.startsWith("/api/auth/users") || url.pathname === "/api/auth/change-password" || url.pathname === "/api/auth/password-policy") {
      const body = (req.method === "POST" || req.method === "PUT") ? await readJsonBody(req) : {};
      await handleUserManagement(req, body, res, url);
      return;
    }

    // Health check endpoint for K8s probes
    if (url.pathname === "/healthz" || url.pathname === "/readyz") {
      // Probes must answer at once: database and cache status come from the
      // last background check, never a live connection made by the probe
      // (a slow database or an instrumented, busy container would otherwise
      // fail readiness and take the pod out of its Route).
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", mcpVersion: MCP_VERSION, buildHash: _MCP_BUILD_HASH, startedAt: _MCP_STARTED_AT, db: _probeState.db, cache: _probeState.cache, checkedAt: _probeState.at }));
      if (Date.now() - _probeState.at > 30_000 && !_probeState.running) {
        _probeState.running = true;
        Promise.all([isHistoryEnabled().catch(() => false), cacheReady().catch(() => false)])
          .then(([db, cache]) => Object.assign(_probeState, { db, cache, at: Date.now() }))
          .finally(() => { _probeState.running = false; });
      }
      return;
    }

    // Agent Registry & A2A discovery (additive — works with any framework).
    // Routes: /.well-known/agent.json, /api/agents, /api/agents/:id, /api/agents/:id/tools
    if (
      url.pathname === "/.well-known/agent.json" ||
      url.pathname === "/api/agents" ||
      url.pathname.startsWith("/api/agents/")
    ) {
      // Accepting accountability for an agent. Lives here rather than in the
      // registry because it needs the request body and, more importantly, the
      // authenticated user: WHO pressed Claim is the substance of the record,
      // not a detail of it. A claim attributed to "operator" would be worth
      // very little at the incident review it exists for.
      // The golden path. Produces a manifest and the grade it will be born
      // with — and deliberately does NOT write it. The manifest belongs in git,
      // reviewed and versioned; a file written into a running pod exists on one
      // replica, vanishes on restart, and disagrees with the repository, which
      // is exactly the drift the governance view is built to report.
      if (url.pathname === "/api/agents/scaffold" && req.method === "POST") {
        try {
          const body = await readJsonBody(req).catch(() => ({}));
          const [{ scaffoldAgent }, { implementedTools }, { getAgents: all }] = await Promise.all([
            import("./agents/scaffold.js"),
            import("./agents/tool-index.js"),
            import("./agents/registry.js"),
          ]);
          const out = scaffoldAgent(body, {
            existingIds: (await all()).map((a) => a.id),
            servedTools: await implementedTools(),
          });
          return sendJson(res, 200, out);
        } catch (err) { return sendJson(res, 400, { ok: false, errors: [{ message: err.message }] }); }
      }

      // The tools a new agent can legitimately claim — the served ones, minus
      // any already taken. Offered because "which tools exist" was previously
      // knowable only by reading the source.
      if (url.pathname === "/api/agents/available-tools" && req.method === "GET") {
        try {
          const [{ implementedTools }, { getAgents: all }] = await Promise.all([
            import("./agents/tool-index.js"),
            import("./agents/registry.js"),
          ]);
          const served = await implementedTools();
          if (!served) return sendJson(res, 200, { available: false, tools: [], note: "The served tool list could not be read." });
          const taken = new Map();
          for (const a of await all()) for (const t of a.tools || []) taken.set(t, a.id);
          return sendJson(res, 200, {
            available: true,
            tools: [...served].sort().map((name) => ({ name, claimedBy: taken.get(name) || null })),
          });
        } catch (err) { return sendJson(res, 400, { available: false, tools: [], error: err.message }); }
      }

      // Promoting an agent off probation. Routed through the same approval
      // workflow a migration uses, with the agent's scorecard as the evidence —
      // "let other teams depend on this" is a request that has to justify
      // itself, and the ten checks are the justification.
      {
        const m = url.pathname.match(/^\/api\/agents\/([\w.-]+)\/promotion$/);
        if (m) {
          const agentId = m[1];
          const actor = req.user?.name || null;
          const promo = await import("./agents/promotion.js");

          if (req.method === "GET") {
            return sendJson(res, 200, { agentId, promotion: await promo.getPromotion(agentId) });
          }
          if (!actor) return sendJson(res, 401, { ok: false, error: "Sign in before requesting or deciding a promotion." });

          if (req.method === "POST") {
            const body = await readJsonBody(req).catch(() => ({}));
            // Posture and scorecard come from the same place the console shows
            // them, so the evidence on the change request is exactly what the
            // requester was looking at.
            const { buildPostureFor } = await import("./agents/registry.js");
            const ctx = await buildPostureFor(agentId).catch(() => null);
            if (!ctx) return sendJson(res, 404, { ok: false, error: `No agent "${agentId}" in the registry.` });

            if (body?.decision) {
              return sendJson(res, 200, await promo.decidePromotion(agentId, {
                decision: body.decision, approver: actor, comment: body.comment || null,
              }));
            }
            const out = await promo.requestPromotion(agentId, {
              posture: ctx.posture, scorecard: ctx.scorecard, actor, reason: body?.reason || null,
            });
            return sendJson(res, out.ok ? 200 : 400, out);
          }
        }
      }

      const claimMatch = url.pathname.match(/^\/api\/agents\/([\w.-]+)\/owner$/);
      if (claimMatch) {
        const agentId = claimMatch[1];
        const { claimOwner, releaseOwner } = await import("./services/agent-ownership.js");
        const actor = req.user?.name || null;
        if (!actor) return sendJson(res, 401, { ok: false, error: "Sign in before claiming an agent." });

        const { getAgentById } = await import("./agents/registry.js");
        if (!(await getAgentById(agentId))) {
          return sendJson(res, 404, { ok: false, error: `No agent "${agentId}" in the registry.` });
        }
        if (req.method === "DELETE") {
          return sendJson(res, 200, await releaseOwner(agentId));
        }
        if (req.method === "POST") {
          const body = await readJsonBody(req).catch(() => ({}));
          // Default the owner to the person acting. Claiming an agent for
          // yourself is the common case and should not need a form; naming
          // somebody else stays possible and is recorded as a separate fact.
          const out = await claimOwner(agentId, {
            owner: body?.owner || actor,
            actor,
            source: body?.source || (body?.owner && body.owner !== actor ? "assigned" : "self"),
            note: body?.note || null,
          });
          return sendJson(res, out.ok ? 200 : 400, out);
        }
      }

      // ── Is each agent still answering correctly? ──────────────────────
      // The governance lens answers "what is this agent permitted to do".
      // This answers "is it working", which is a different question and the
      // one nothing could answer before: every other check watches whether an
      // agent RAN, none watched whether it was RIGHT.
      if (url.pathname === "/api/agents/health") {
        const { lastSweep, sweepAgentHealth } = await import("./agents/health-sweep.js");
        if (req.method === "GET") {
          const last = lastSweep();
          // Never run a sweep implicitly on a GET — a page load must not run
          // every canary and raise incidents as a side effect. Say it has not
          // run yet, and offer the button.
          if (!last) return sendJson(res, 200, { ranYet: false, note: "No health sweep has run in this process yet. One runs automatically a minute after start and every few hours after that; POST to this path to run one now." });
          return sendJson(res, 200, { ranYet: true, ...last });
        }
        if (req.method === "POST") {
          const body = await readJsonBody(req).catch(() => ({}));
          // act defaults to FALSE from the console: pressing a button must not
          // quarantine agents and open incidents unless that was asked for.
          const out = await sweepAgentHealth({ act: body?.act === true, days: Math.min(90, Math.max(1, Number(body?.days) || 7)) });
          return sendJson(res, 200, { ranYet: true, ...out });
        }
      }

      if (req.method === "POST" && url.pathname === "/api/agents/health/canary") {
        const body = await readJsonBody(req).catch(() => ({}));
        const { runCanaryFor } = await import("./agents/canary-store.js");
        const out = await runCanaryFor(body?.agentId);
        if (!out) return sendJson(res, 404, { error: `No canary is defined for "${body?.agentId}". Nothing checks whether its answers are right.` });
        return sendJson(res, 200, out);
      }

      const quarMatch = url.pathname.match(/^\/api\/agents\/([\w.-]+)\/quarantine$/);
      if (quarMatch) {
        const agentId = quarMatch[1];
        const actor = req.user?.name || null;
        if (!actor) return sendJson(res, 401, { ok: false, error: "Sign in before taking an agent out of circulation." });
        const { getAgentById } = await import("./agents/registry.js");
        if (!(await getAgentById(agentId))) return sendJson(res, 404, { ok: false, error: `No agent "${agentId}" in the registry.` });
        const { quarantineAgent, releaseAgent } = await import("./agents/quarantine.js");
        const { invalidateGatekeeper } = await import("./agents/gatekeeper.js");

        if (req.method === "POST") {
          const body = await readJsonBody(req).catch(() => ({}));
          try {
            const rec = await quarantineAgent(agentId, {
              reason: body?.reason || "manual",
              detail: body?.detail || null,
              evidence: body?.evidence || null,
              source: "human", by: actor,
            });
            invalidateGatekeeper();
            return sendJson(res, 200, { ok: true, quarantine: rec });
          } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
        }
        // Release is always a human with a reason — see quarantine.js for why
        // nothing automatic is allowed to do this.
        if (req.method === "DELETE") {
          const body = await readJsonBody(req).catch(() => ({}));
          try {
            const rec = await releaseAgent(agentId, { by: actor, note: body?.note });
            if (!rec) return sendJson(res, 404, { ok: false, error: `${agentId} is not quarantined.` });
            invalidateGatekeeper();
            return sendJson(res, 200, { ok: true, quarantine: rec });
          } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
        }
      }

      const handled = await handleAgentRegistryRoutes(req, res, url);
      if (handled) return;
    }

    // OpenAPI 3.1 spec — serves the standards-compliant API description.
    if (req.method === "GET" && (url.pathname === "/openapi.yaml" || url.pathname === "/openapi.json")) {
      try {
        const specPath = resolve(process.cwd(), "adapters/rest-api/openapi.yaml");
        const data = await readFile(specPath);
        const ct = url.pathname.endsWith(".json") ? "application/json" : "application/yaml";
        res.writeHead(200, { "Content-Type": ct, "Cache-Control": "public, max-age=300" });
        res.end(data);
        return;
      } catch {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "OpenAPI spec not found" }));
        return;
      }
    }

    // Per-agent MCP endpoints — /mcp/<agent-id>/sse and /mcp/<agent-id>/message
    if (url.pathname.startsWith("/mcp/")) {
      const handled = await handleAgentMcpRoutes(req, res, url);
      if (handled) return;
    }

    // Diagnostic endpoint — checks K8s API connectivity, token, auth mode
    if (req.method === "GET" && url.pathname === "/api/diag") {
      const _diagCluster = url.searchParams.get("cluster");
      if (_diagCluster && _diagCluster !== "local") {
        const cached = getAgentCachedResponse(_diagCluster, "/api/diag");
        if (cached) return sendJson(res, 200, cached);
      }
      const diag = {
        authMode: getAuthMode(),
        k8sHost: process.env.KUBERNETES_SERVICE_HOST || "(not set)",
        k8sPort: process.env.KUBERNETES_SERVICE_PORT || "(not set)",
        openshiftApiUrl: process.env.OPENSHIFT_API_URL || `https://${process.env.KUBERNETES_SERVICE_HOST || "?"}:${process.env.KUBERNETES_SERVICE_PORT || "?"}`,
        tokenAvailable: false,
        k8sApiReachable: false,
        k8sApiError: null,
        k8sApiLatencyMs: null,
        nodeCount: null,
        db: await isHistoryEnabled(),
        cache: await cacheReady(),
      };
      try {
        const { readFile: rf } = await import("node:fs/promises");
        const tk = await rf("/var/run/secrets/kubernetes.io/serviceaccount/token", "utf8").catch(() => null);
        diag.tokenAvailable = !!tk;
        if (!tk && process.env.OPENSHIFT_TOKEN) diag.tokenAvailable = true;
      } catch { diag.tokenAvailable = false; }
      try {
        const start = Date.now();
        const resp = await ocpGet("/api/v1/nodes");
        diag.k8sApiLatencyMs = Date.now() - start;
        diag.k8sApiReachable = true;
        diag.nodeCount = (resp.items || []).length;
      } catch (e) {
        diag.k8sApiReachable = false;
        diag.k8sApiError = e.message;
      }
      // External DNS resolution check
      diag.externalDns = { tested: false };
      try {
        const { resolve4 } = await import("node:dns/promises");
        const host = url.searchParams.get("dnsTest") || "documentquery.openai.azure.com";
        diag.externalDns.host = host;
        const start = Date.now();
        const addrs = await resolve4(host);
        diag.externalDns.resolved = true;
        diag.externalDns.addresses = addrs;
        diag.externalDns.latencyMs = Date.now() - start;
        diag.externalDns.tested = true;
      } catch (dnsErr) {
        diag.externalDns.resolved = false;
        diag.externalDns.error = dnsErr.code || dnsErr.message;
        diag.externalDns.tested = true;
      }
      diag.proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "(not set)";
      // TCP+TLS connectivity test to Azure endpoint
      diag.externalHttps = { tested: false };
      const testHost = url.searchParams.get("dnsTest") || "documentquery.openai.azure.com";
      try {
        const { connect } = await import("node:tls");
        await new Promise((resolve) => {
          const start = Date.now();
          let connected = false;
          const sock = connect(443, testHost, { servername: testHost, rejectUnauthorized: false, timeout: 8000 }, () => {
            connected = true;
            diag.externalHttps = { tested: true, connected: true, latencyMs: Date.now() - start, host: testHost, tlsVersion: sock.getProtocol?.() || "unknown" };
            sock.end();
            resolve();
          });
          sock.on("error", (e) => { if (!connected) { diag.externalHttps = { tested: true, connected: false, host: testHost, error: e.code || e.message }; resolve(); } });
          sock.on("timeout", () => { if (!connected) { diag.externalHttps = { tested: true, connected: false, host: testHost, error: "TIMEOUT (8s)" }; sock.destroy(); resolve(); } });
        });
      } catch (tlsErr) {
        diag.externalHttps = { tested: true, connected: false, host: testHost, error: tlsErr.code || tlsErr.message };
      }
      // Actual HTTP request test
      diag.externalHttp = { tested: false };
      try {
        const https = await import("node:https");
        const httpResult = await new Promise((resolve) => {
          const start = Date.now();
          const req = https.get(`https://${testHost}/`, { rejectUnauthorized: false, timeout: 10000 }, (res) => {
            resolve({ tested: true, connected: true, statusCode: res.statusCode, latencyMs: Date.now() - start, host: testHost });
            res.resume();
          });
          req.on("error", (e) => resolve({ tested: true, connected: false, host: testHost, error: e.code || e.message }));
          req.on("timeout", () => { req.destroy(); resolve({ tested: true, connected: false, host: testHost, error: "TIMEOUT (10s)" }); });
        });
        diag.externalHttp = httpResult;
      } catch (httpErr) {
        diag.externalHttp = { tested: true, connected: false, host: testHost, error: httpErr.code || httpErr.message };
      }
      diag.nodeTlsRejectUnauthorized = process.env.NODE_TLS_REJECT_UNAUTHORIZED || "(not set)";
      sendJson(res, 200, diag);
      return;
    }

    // ── Security & Governance APIs ────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/access-level") {
      sendJson(res, 200, { accessLevel: getAccessLevel() });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/validate-command") {
      const parsed = await readJsonBody(req);
      const result = validateCommand(parsed.command, {
        accessLevel: parsed.accessLevel,
        allowedNamespaces: parsed.allowedNamespaces,
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/components") {
      sendJson(res, 200, getComponentCatalog());
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/telemetry-status") {
      sendJson(res, 200, getTelemetryStatus());
      return;
    }

    // -----------------------------------------------------------------------
    // MCP Hub API — manage external MCP server connections
    // -----------------------------------------------------------------------
    if (url.pathname === "/api/hub/servers" && req.method === "GET") {
      return sendJson(res, 200, { servers: hubListServers() });
    }
    if (url.pathname === "/api/hub/servers" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        // Who brought this agent in. A FACT, recorded automatically, and not
        // the same thing as an owner — nobody has accepted accountability by
        // connecting a server. Kept because for an external agent it is the
        // first question anyone asks, and the only moment it is known for free.
        const result = await hubConnect({ ...body, onboardedBy: req.user?.name || null });
        return sendJson(res, 201, { server: result });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    if (url.pathname === "/api/hub/tools" && req.method === "GET") {
      const tools = hubGetAllTools();
      return sendJson(res, 200, { tools, count: tools.length });
    }
    // /api/hub/servers/:id/disconnect
    {
      const hubM = url.pathname.match(/^\/api\/hub\/servers\/([^/]+)\/disconnect$/);
      if (hubM && req.method === "POST") {
        try {
          const result = await hubDisconnect(decodeURIComponent(hubM[1]));
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
    }
    // /api/hub/servers/:id/reconnect
    {
      const hubM = url.pathname.match(/^\/api\/hub\/servers\/([^/]+)\/reconnect$/);
      if (hubM && req.method === "POST") {
        try {
          const result = await hubReconnect(decodeURIComponent(hubM[1]));
          return sendJson(res, 200, { server: result });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
    }
    // DELETE /api/hub/servers/:id
    {
      const hubM = url.pathname.match(/^\/api\/hub\/servers\/([^/]+)$/);
      if (hubM && req.method === "DELETE") {
        try {
          const result = await hubDisconnect(decodeURIComponent(hubM[1]));
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
    }
    // POST /api/hub/tools/call — call any tool through the hub
    if (url.pathname === "/api/hub/tools/call" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const { tool, arguments: args } = body;
        if (!tool) return sendJson(res, 400, { error: "Missing tool name" });
        const result = await hubCallTool(tool, args || {});
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }
    // POST /api/hub/orchestrate — run the full orchestrator (LLM + tool calls)
    if (url.pathname === "/api/hub/orchestrate" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const { message, llmOpts, serverFilter, conversationHistory } = body;
        if (!message) return sendJson(res, 400, { error: "Missing message" });
        const result = await runOrchestrator({
          userMessage: message,
          llmOpts: llmOpts || {},
          serverFilter: serverFilter || null,
          conversationHistory: conversationHistory || null,
        });
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }
    // GET /api/hub/status — hub summary
    if (url.pathname === "/api/hub/status" && req.method === "GET") {
      const servers = hubListServers();
      return sendJson(res, 200, {
        totalServers: servers.length,
        totalTools: hubGetToolCount(),
        servers: servers.map((s) => ({ id: s.id, name: s.name, status: s.status, toolCount: s.toolCount })),
      });
    }

    // -----------------------------------------------------------------------
    // AI Intelligence APIs — Proactive Monitor, Knowledge Base, Automation, Predictions
    // -----------------------------------------------------------------------

    // Proactive AI insights
    // Another cluster's insights come from its own agent (proxied above). If we
    // got here for one, its agent is not reachable: show nothing rather than ours.
    if (LIVE_INTEL_RE.test(url.pathname) && !servesOwnCluster(_reqCluster)) {
      const summary = { critical: 0, warning: 0, info: 0, total: 0, lastScan: null };
      const empty = { insights: [], summary, proactive: summary, monitoring: false, predictions: [], trends: [], knowledgeBase: kbGetStats(), automationRules: listRules().length, unavailable: true,
        notice: `Insights and predictions for ${_reqCluster} come from its agent, which is not reachable from the hub.` };
      return sendJson(res, 200, req.method === "GET" ? empty : { error: empty.notice });
    }
    if (url.pathname === "/api/intelligence/insights" && req.method === "GET") {
      return sendJson(res, 200, { insights: getInsights(), summary: getInsightsSummary(), monitoring: isMonitorRunning() });
    }
    if (url.pathname === "/api/intelligence/insights/dismiss" && req.method === "POST") {
      const body = await readJsonBody(req);
      dismissInsight(body.id);
      return sendJson(res, 200, { ok: true });
    }
    if (url.pathname === "/api/intelligence/insights/analyze" && req.method === "POST") {
      const body = await readJsonBody(req);
      const result = await analyzeInsight(body.id, body.llmOpts || {});
      return sendJson(res, 200, result || { error: "Not found" });
    }
    // Queue an insight's recommended remediation for operator review. We record
    // it to the immutable audit trail rather than executing a raw command blind,
    // then dismiss the insight from the active list (it has been actioned).
    if (url.pathname === "/api/intelligence/insights/fix" && req.method === "POST") {
      const body = await readJsonBody(req);
      if (!body.command) return sendJson(res, 400, { error: "command required" });
      try {
        await logAuditTrailEvent({
          type: "action_taken",
          severity: "info",
          title: "Remediation queued from AI insight",
          details: { insightId: body.id || null, command: body.command },
          username: (req.user && req.user.name) || "dashboard",
          source: "intelligence",
        });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
      if (body.id) { try { dismissInsight(body.id); } catch { /* best effort */ } }
      return sendJson(res, 200, { ok: true, queued: true });
    }

    // Knowledge Base
    if (url.pathname === "/api/intelligence/kb" && req.method === "GET") {
      // Shared know-how: this cluster's entries first, others marked "learned on …".
      const kc = requestedCluster(url);
      const { learnedOn } = await import("./services/knowledge-base.js");
      const entries = kbGetAll(50).map((e) => { const lo = learnedOn(e); return { ...e, learnedOn: lo, here: !lo || sameCluster(lo, kc) }; })
        .sort((a, b) => Number(b.here) - Number(a.here));
      return sendJson(res, 200, { entries, stats: kbGetStats(), cluster: kc });
    }
    if (url.pathname === "/api/intelligence/kb/search" && req.method === "POST") {
      const body = await readJsonBody(req);
      const matches = await kbFindSimilar(body);
      return sendJson(res, 200, { matches, context: buildKBContext(matches) });
    }
    if (url.pathname === "/api/intelligence/kb/record" && req.method === "POST") {
      const body = await readJsonBody(req);
      const entry = await recordResolution({ ...body, cluster: requestedCluster(url) });
      return sendJson(res, 201, { entry });
    }
    if (url.pathname === "/api/intelligence/kb/rate" && req.method === "POST") {
      const body = await readJsonBody(req);
      await rateResolution(body.id, body.delta || 1);
      return sendJson(res, 200, { ok: true });
    }

    // Automation Rules
    if (url.pathname === "/api/intelligence/rules" && req.method === "GET") {
      return sendJson(res, 200, { rules: listRules() });
    }
    if (url.pathname === "/api/intelligence/rules" && req.method === "POST") {
      const body = await readJsonBody(req);
      if (!body.description) return sendJson(res, 400, { error: "Missing rule description" });
      const result = await createRule(body.description, body.name);
      if (result.error) return sendJson(res, 400, result);
      return sendJson(res, 201, result);
    }
    {
      const ruleM = url.pathname.match(/^\/api\/intelligence\/rules\/(\d+)$/);
      if (ruleM && req.method === "DELETE") {
        await deleteRule(parseInt(ruleM[1]));
        return sendJson(res, 200, { ok: true });
      }
      if (ruleM && req.method === "PATCH") {
        const body = await readJsonBody(req);
        if (body.enabled !== undefined) await toggleRule(parseInt(ruleM[1]), body.enabled);
        return sendJson(res, 200, { ok: true });
      }
    }
    if (url.pathname === "/api/intelligence/rules/evaluate" && req.method === "POST") {
      const insights = getInsights();
      const triggered = evaluateRules(insights);
      const results = await executeRuleActions(triggered);
      return sendJson(res, 200, { triggered: triggered.length, results });
    }

    // Predictive Intelligence
    if (url.pathname === "/api/intelligence/predictions" && req.method === "GET") {
      return sendJson(res, 200, { predictions: getPredictions(), trends: getTrends() });
    }
    if (url.pathname === "/api/intelligence/predictions/run" && req.method === "POST") {
      const predictions = await runPredictiveAnalysis();
      return sendJson(res, 200, { predictions, trends: getTrends() });
    }

    // Combined intelligence dashboard
    if (url.pathname === "/api/intelligence/dashboard" && req.method === "GET") {
      const [predictions, correlationResult] = await Promise.allSettled([
        runPredictiveAnalysis(),
        runCorrelation(),
      ]);
      return sendJson(res, 200, {
        proactive: getInsightsSummary(),
        insights: getInsights().slice(0, 10),
        predictions: predictions.status === "fulfilled" ? predictions.value : [],
        knowledgeBase: kbGetStats(),
        automationRules: listRules().length,
        monitoring: isMonitorRunning(),
        crossCluster: correlationResult.status === "fulfilled" ? correlationResult.value : null,
      });
    }

    // Incident automation settings — runtime-configurable policy (no redeploy).
    if (url.pathname === "/api/intelligence/incident-settings" && req.method === "GET") {
      try {
        const { loadIncidentSettings, DEFAULTS } = await import("./services/incident-settings.js");
        const s = await loadIncidentSettings();
        return sendJson(res, 200, { settings: s, defaults: DEFAULTS });
      } catch (err) { return sendJson(res, 200, { error: err.message }); }
    }
    if (url.pathname === "/api/intelligence/incident-settings" && req.method === "POST") {
      if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.2 })) return;
      try {
        const body = await readJsonBody(req);
        const { saveIncidentSettings, verifyAssignmentGroup } = await import("./services/incident-settings.js");
        const saved = await saveIncidentSettings(body || {});
        // Best-effort: tell the operator if the queue name doesn't resolve, so a
        // typo doesn't silently leave every incident unassigned.
        const groupCheck = await verifyAssignmentGroup(saved.assignmentGroup);
        try {
          // NOTE: logAuditTrailEvent is the audit-log.js writer ({type,title,…});
          // the bare `logAuditEvent` in this file is the guardrails one with a
          // completely different shape.
          await logAuditTrailEvent({
            type: "config_change", severity: "info",
            title: `Incident automation settings updated (autoAct=${saved.autoAct})`,
            details: JSON.stringify(saved), source: "incident-settings",
          });
        } catch {}
        return sendJson(res, 200, { settings: saved, groupCheck });
      } catch (err) { return sendJson(res, 400, { error: err.message }); }
    }

    // ── Change ledger — what the automation changed, with revert ────────────
    if (url.pathname === "/api/intelligence/changes" && req.method === "GET") {
      try {
        const { listChanges, changeStats } = await import("./services/change-ledger.js");
        const cluster = requestedCluster(url);
        const [changes, stats] = await Promise.all([
          listChanges({ cluster, limit: parseInt(url.searchParams.get("limit") || "60", 10) }),
          changeStats({ cluster }),
        ]);
        return sendJson(res, 200, { changes, stats });
      } catch (err) { return sendJson(res, 200, { changes: [], error: err.message }); }
    }

    // Revert a ledgered change. ?dryRun=true previews without mutating.
    const revMatch = url.pathname.match(/^\/api\/intelligence\/changes\/([\w-]+)\/revert$/);
    if (revMatch && req.method === "POST") {
      if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.1 })) return;
      try {
        const body = await readJsonBody(req).catch(() => ({}));
        const { revertChange } = await import("./services/incident-orchestrator.js");
        const out = await withClusterContext(url, async () => revertChange(revMatch[1], {
          dryRun: body.dryRun === true,
          actor: body.actor || "operator",
          useNativeUndo: body.useNativeUndo === true,
        }));
        if (out === null) return sendJson(res, 200, { error: "Selected cluster is not reachable." });
        return sendJson(res, 200, out);
      } catch (err) { return sendJson(res, 400, { error: err.message }); }
    }

    // Duplicate-ticket backlog: inspect (GET) or clean up (POST) groups of open
    // incidents this platform raised for the same condition. GET is read-only so
    // the operator can see the groups before acting.
    if (url.pathname === "/api/intelligence/incident-duplicates" && req.method === "GET") {
      try {
        const { reconcileDuplicateBacklog } = await import("./services/incident-orchestrator.js");
        const out = await withClusterContext(url, async () => reconcileDuplicateBacklog({ apply: false }));
        return sendJson(res, 200, out === null ? { groups: [], error: "Cluster not reachable" } : out);
      } catch (err) { return sendJson(res, 200, { groups: [], error: err.message }); }
    }
    if (url.pathname === "/api/intelligence/incident-duplicates/reconcile" && req.method === "POST") {
      if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.05 })) return;
      try {
        const { reconcileDuplicateBacklog } = await import("./services/incident-orchestrator.js");
        const out = await withClusterContext(url, async () => reconcileDuplicateBacklog({ apply: true }));
        if (out === null) return sendJson(res, 200, { error: "Cluster not reachable" });
        try {
          await logAuditTrailEvent({
            type: "action_taken", severity: "info",
            title: `Duplicate incident reconciliation: ${out.linked} linked, ${out.closed} closed`,
            details: JSON.stringify(out), source: "incident-duplicates",
          });
        } catch {}
        return sendJson(res, 200, out);
      } catch (err) { return sendJson(res, 400, { error: err.message }); }
    }

    // Autonomous incident detection — Phase 1, SHADOW MODE.
    // Evaluates industry-standard thresholds against live cluster state and
    // returns the incidents that WOULD be opened. Strictly read-only: no
    // ServiceNow ticket, no notification, no remediation.
    if (url.pathname === "/api/intelligence/detected-incidents" && req.method === "GET") {
      if (!featureFlags.incidentAutoDetect()) {
        return sendJson(res, 200, {
          disabled: true, shadowMode: true, incidents: [],
          notice: "Incident auto-detection is disabled (INCIDENT_AUTO_DETECT=false).",
        });
      }
      try {
        const { detectIncidents } = await import("./services/incident-detector.js");
        // One scan per cluster serves every open page for DETECT_CACHE_MS (a full scan reads pods, nodes,
        // operators and Prometheus); concurrent requests share the scan already running.
        const dk = clusterKeyOf(url.searchParams.get("cluster") || "local");
        const hit = _detectCache.get(dk);
        let out;
        if (hit && Date.now() - hit.at < (Number(process.env.DETECT_CACHE_MS) || 30_000) && url.searchParams.get("fresh") !== "1") out = hit.data;
        else {
          let run = _detectInflight.get(dk);
          if (!run) {
            run = withClusterContext(url, async () => detectIncidents({ cluster: url.searchParams.get("cluster") || "local" }))
              .then((d) => { if (d) _detectCache.set(dk, { at: Date.now(), data: d }); return d; })
              .finally(() => _detectInflight.delete(dk));
            _detectInflight.set(dk, run);
          }
          out = await run;
        }
        if (out === null) {
          return sendJson(res, 200, { shadowMode: true, incidents: [], error: "Selected cluster is not reachable." });
        }
        return sendJson(res, 200, { ...out, autoActEnabled: featureFlags.incidentAutoAct() });
      } catch (err) {
        return sendJson(res, 200, { shadowMode: true, incidents: [], error: err.message });
      }
    }

    // ── Autonomous incident sessions (Phase 2) ────────────────────────────
    // Managed lifecycle: promote a detection → RCA → ServiceNow INC → fix →
    // dry-run → AWAITING_APPROVAL → (human click) → apply → verify → close.
    // ── Dashboard additions: owners, trends, cost rates, capacity plan, right-size by Git PR ──
    if (url.pathname.startsWith("/api/dashboard/x/")) {
      try {
        const DX = await import("./services/dashboard-extras.js");
        const { kvStore } = await import("./utils/kv-store.js");
        const cluster = requestedCluster(url), ck = clusterKeyOf(cluster);
        const sub = url.pathname.slice("/api/dashboard/x/".length);
        if (sub === "owners" && req.method === "GET") {
          const hit = _dashOwners.get(ck);
          if (hit && Date.now() - hit.at < 600_000) return sendJson(res, 200, hit.data);
          const items = (await inCluster(cluster, () => ocpGet("/api/v1/namespaces")).catch(() => null))?.items || [];
          const data = { owners: Object.fromEntries(items.map((n) => [n.metadata?.name, DX.ownerOf(n)]).filter(([, o]) => o)) };
          _dashOwners.set(ck, { at: Date.now(), data });
          return sendJson(res, 200, data);
        }
        if (sub === "trend" && req.method === "GET") {
          const metric = url.searchParams.get("metric");
          if (!DX.TREND_METRICS.has(metric)) return sendJson(res, 400, { error: "unknown metric" });
          const all = (await kvStore.get("dash_trends").catch(() => null)) || {};
          const v = url.searchParams.get("value");
          const r = DX.recordTrend(all[ck] || {}, metric, v == null || v === "" ? null : Number(v));
          if (v != null && v !== "") { all[ck] = r.store; await kvStore.set("dash_trends", all).catch(() => {}); }
          return sendJson(res, 200, { series: r.series, delta: r.delta, since: r.since });
        }
        if (sub === "cost-rates") {
          if (req.method === "GET") return sendJson(res, 200, { rates: DX.cleanRates((await kvStore.get("cost_rates").catch(() => null)) || {}), canManage: checkPermission(req, "manage") });
          if (req.method === "PUT") {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Cost rates need the Admin role" });
            const rates = DX.cleanRates(await readJsonBody(req).catch(() => ({})));
            await kvStore.set("cost_rates", rates);
            return sendJson(res, 200, { rates });
          }
        }
        if (sub === "capacity-plan" && req.method === "GET") {
          const hit = _dashCap.get(ck);
          if (hit && Date.now() - hit.at < 120_000) return sendJson(res, 200, hit.data);
          const data = await inCluster(cluster, async () => {
            const PR = await import("./services/prometheus.js");
            const memB = (q) => { const m = /^(\d+(?:\.\d+)?)([KMGTE]i?)?$/.exec(String(q || "")); if (!m) return 0; return parseFloat(m[1]) * ({ Ki: 1024, Mi: 1048576, Gi: GiB_, Ti: GiB_ * 1024, K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[m[2]] || 1); };
            const cpu = (q) => { const v = String(q || ""); return v.endsWith("m") ? parseFloat(v) / 1000 : parseFloat(v) || 0; };
            const nodes = ((await ocpGet("/api/v1/nodes"))?.items || []).map((n) => ({ name: n.metadata.name, schedulable: !n.spec?.unschedulable && !(n.spec?.taints || []).some((t) => t.effect === "NoSchedule"), allocMemB: memB(n.status?.allocatable?.memory), allocCpu: cpu(n.status?.allocatable?.cpu) }));
            const byNode = async (expr) => { const out = {}; for (const r of (await PR.promQuery(expr).catch(() => [])) || []) if (r.metric?.node) out[r.metric.node] = Number(r.value?.[1]) || 0; return out; };
            const live = `* on (namespace, pod) group_left() (max by (namespace, pod) (kube_pod_status_phase{phase=~"Running|Pending"}) == 1)`;
            const [rm, rc, lm, lc] = await Promise.all([
              byNode(`sum by (node) (kube_pod_container_resource_requests{resource="memory"} ${live})`), byNode(`sum by (node) (kube_pod_container_resource_requests{resource="cpu"} ${live})`),
              byNode(`sum by (node) (kube_pod_container_resource_limits{resource="memory"} ${live})`), byNode(`sum by (node) (kube_pod_container_resource_limits{resource="cpu"} ${live})`)]);
            const merge = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, { memB: a[k] || 0, cpu: b[k] || 0 }]));
            const usedByNode = {};
            for (const m of (await ocpGet("/apis/metrics.k8s.io/v1beta1/nodes").catch(() => null))?.items || []) usedByNode[m.metadata.name] = { memB: memB(m.usage?.memory), cpu: cpu(m.usage?.cpu) };
            const nowS = Math.floor(Date.now() / 1000);
            const [ser] = await PR.promRange(`sum(kube_pod_container_resource_requests{resource="memory"} ${live})`, nowS - 7 * 86400, nowS, "3600").catch(() => []);
            return DX.capacityPlan({ nodes, reqByNode: merge(rm, rc), limByNode: merge(lm, lc), usedByNode, reqSeries: (ser?.values || []).map(([t, v]) => [t * 1000, Number(v)]) });
          }).catch((e) => ({ available: false, reason: e.message }));
          const out = data || { available: false, reason: "The cluster is not reachable" };
          _dashCap.set(ck, { at: Date.now(), data: out });
          return sendJson(res, 200, out);
        }
        if (sub === "rightsize" && req.method === "POST") {
          if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Right-sizing needs the Operator role" });
          if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.05 })) return;
          const b = await readJsonBody(req).catch(() => ({}));
          const ns = String(b.namespace || ""), pod = String(b.name || "");
          if (!/^[a-z0-9-]{1,63}$/.test(ns) || !/^[a-z0-9.-]{1,253}$/.test(pod)) return sendJson(res, 400, { error: "namespace and name are required" });
          const { workloadOf } = await import("./utils/workload-name.js");
          const target = workloadOf(pod);
          const cpuReq = b.cpuRecommend ? `${Math.max(10, Math.round(Number(b.cpuRecommend)))}m` : null;
          const memReq = b.memRecommend ? `${Math.max(16, Math.round(Number(b.memRecommend)))}Mi` : null;
          if (!cpuReq && !memReq) return sendJson(res, 400, { error: "No recommendation to apply" });
          const GO = await import("./services/gitops-followup.js");
          const git = await import("./services/remediation/git-providers.js");
          const session = { id: `rightsize-${ns}-${target}-${Date.now().toString(36)}`, namespace: ns, target, title: `right-size ${ns}/${target}`,
            remediation: { action: "rightsize", workloadKind: "deployment", container: b.container || null, cpuReq, memReq, saving: b.saving || null } };
          const out = await inCluster(cluster, () => GO.followUp(session, { get: ocpGet, git })).catch((e) => ({ error: e.message }));
          const cmd = `oc set resources deployment/${target} -n ${ns}${b.container ? ` -c ${b.container}` : ""} --requests=${[cpuReq && `cpu=${cpuReq}`, memReq && `memory=${memReq}`].filter(Boolean).join(",")}`;
          await logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Right-size proposed: ${ns}/${target}`, details: JSON.stringify({ cpuReq, memReq, pr: out?.pr || null }), namespace: ns, username: req.user?.name || null, source: "dashboard" }).catch(() => {});
          if (out?.pr) return sendJson(res, 200, { managed: true, pr: out.pr, app: out.app, suggested: out.suggested });
          return sendJson(res, 200, { managed: !!out?.managed, app: out?.app || null, error: out?.error || null, suggested: out?.suggested || null, command: cmd,
            note: out?.managed ? "Managed by Argo CD — change Git (a pull request could not be opened: " + (out.error || "unknown") + ")" : "Not managed by Argo CD — apply through AI Chat or your change process" });
        }
        return sendJson(res, 404, { error: "Not found" });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    // ── Raise the ServiceNow ticket for an incident by hand (when it was not raised automatically) ──
    {
      const tm = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/raise-ticket$/);
      if (tm && req.method === "POST") {
        if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Raising a ticket needs the Operator role" });
        if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.05 })) return;
        const ORCH = await import("./services/incident-orchestrator.js");
        const s = await ORCH.getIncidentSession(tm[1]);
        if (!s) return sendJson(res, 404, { error: "Incident not found" });
        if (s.incidentNumber) return sendJson(res, 200, { incidentNumber: s.incidentNumber, already: true });
        await ORCH.raiseTicket(s, { manual: true });
        logAuditTrailEvent({ type: "action_taken", severity: "info", title: `ServiceNow ticket ${s.incidentNumber ? `${s.incidentNumber} raised` : "not raised"} for ${s.title}`, details: { id: s.id, error: s.incidentError || null }, username: req.user?.name || "operator", source: "ai-operations" }).catch(() => {});
        return sendJson(res, s.incidentNumber ? 200 : 502, s.incidentNumber ? { incidentNumber: s.incidentNumber } : { error: s.incidentError || "ServiceNow did not return a ticket number" });
      }
    }
    // ── SOP library (RAG): documents, sources, drafts, and the grounded fix plan per incident ──
    if (url.pathname.startsWith("/api/sop-library") || /^\/api\/intelligence\/incident-sessions\/[\w-]+\/sop-plan$/.test(url.pathname)) {
      try {
        const LIB = await import("./services/sop-library.js");
        const RAG = await import("./services/sop-rag.js");
        const ORCH = await import("./services/incident-orchestrator.js");
        const who = req.user?.name || (getAuthMode() === "none" ? "admin" : "operator");
        const pm = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/sop-plan$/);
        if (pm) {
          const s = await ORCH.getIncidentSession(pm[1]);
          if (!s) return sendJson(res, 404, { error: "Incident not found" });
          if (req.method === "GET") return sendJson(res, 200, s.sopPlan || null);
          if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
          if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.05 })) return;
          return sendJson(res, 200, await sopPlanFor(s));
        }
        const cluster = requestedCluster(url);
        const GUARD = await import("./services/sop-guard.js");
        const reader = sopReader(req);
        if (req.method === "GET" && url.pathname === "/api/sop-library") {
          const docs = (await LIB.listDocuments()).filter((d) => GUARD.canRead(d, reader));
          const all = await ORCH.listSessions({});
          const mine = all.filter((x) => sameCluster(x.cluster, cluster) && x.sopPlan && Date.now() - Date.parse(x.detectedAt || 0) < 30 * 86400000);
          const use = new Map();
          for (const x of all) for (const id of new Set((x.sopPlan?.sources || []).filter((y) => y.kind === "sop").slice(0, 1).map((y) => y.docId))) {
            const u = use.get(id) || { used: 0, ok: 0, done: 0 }; u.used++;
            if (x.resolvedAt || x.state === "escalated") { u.done++; if (x.verification?.ok && !x.selfHealed) u.ok++; }
            use.set(id, u);
          }
          const E = await import("./services/private-ai/embeddings.js");
          const rows = docs.map((d) => ({ id: d.id, title: d.title, kind: d.kind, source: d.source, url: d.sourceRef?.url || null, owner: d.owner, updatedAt: d.updatedAt, status: d.status,
            appliesTo: d.appliesTo, sections: d.sections.length, steps: d.steps.length, access: d.access?.level || "internal", review: d.status === "quarantined" ? (d.safety?.findings || []).filter((f) => f.kind !== "hidden").length : 0, ...(use.get(d.id) || { used: 0, ok: 0, done: 0 }), drift: _sopDrift.get(`${d.id}|${clusterKeyOf(cluster)}`)?.status || null }))
            .sort((a, b) => (a.status === "draft") - (b.status === "draft") || b.used - a.used || a.title.localeCompare(b.title));
          return sendJson(res, 200, {
            docs: rows,
            stats: { docs: docs.filter((d) => d.status !== "draft").length, sops: docs.filter((d) => d.kind === "sop" && d.status !== "draft").length, cards: docs.filter((d) => d.kind !== "sop").length,
              coverage: mine.length ? Math.round((mine.filter((x) => x.sopPlan.checks?.documented?.ok).length / mine.length) * 100) : null, planned: mine.length,
              outOfDate: rows.filter((r) => r.drift === "out of date").length, drafts: rows.filter((r) => r.status === "draft").length, review: rows.filter((r) => r.status === "quarantined").length, restricted: rows.filter((r) => ["restricted", "confidential"].includes(r.access)).length },
            rag: { embeddings: E.embeddingsConfigured(), model: E.embeddingModel()?.model || null, vectors: (await LIB.vectorsOf()).size, rerank: !!process.env.PRIVATE_AI_RERANK_URL },
            sources: await LIB.listSources(), canManage: checkPermission(req, "manage"),
          });
        }
        if (url.pathname === "/api/sop-library/sources") {
          if (req.method === "GET") return sendJson(res, 200, { sources: await LIB.listSources(), git: (await import("./services/remediation/git-providers.js")).gitStatus() });
          if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Knowledge sources need the Admin role" });
          if (req.method === "POST") { const b = await readJsonBody(req).catch(() => ({})); return sendJson(res, 200, await LIB.saveSource(b)); }
          return sendJson(res, 405, { error: "Method not allowed" });
        }
        const srcM = url.pathname.match(/^\/api\/sop-library\/sources\/([\w.-]+)(\/sync)?$/);
        if (srcM) {
          if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Knowledge sources need the Admin role" });
          const src = (await LIB.listSources()).find((x) => x.id === srcM[1]);
          if (!src) return sendJson(res, 404, { error: "Source not found" });
          if (srcM[2] && req.method === "POST") { if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.02 })) return; return sendJson(res, 200, await LIB.syncSource(src, { embed: await sopEmbedFn() })); }
          if (!srcM[2] && req.method === "DELETE") { await LIB.removeSource(src.id); return sendJson(res, 200, { ok: true }); }
          return sendJson(res, 405, { error: "Method not allowed" });
        }
        if (url.pathname === "/api/sop-library/upload" && req.method === "POST") {
          if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Uploading documents needs the Admin role" });
          if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.2 })) return;
          const b = await readJsonBody(req, 8 * 1024 * 1024).catch(() => null);
          if (!b?.name || !b?.contentBase64) return sendJson(res, 400, { error: "name and contentBase64 are required" });
          const buf = Buffer.from(String(b.contentBase64), "base64");
          if (buf.length > 5 * 1024 * 1024) return sendJson(res, 413, { error: "Files up to 5 MB" });
          const { text, format } = await LIB.extractText(String(b.name), buf);
          const DG = await import("./services/sop-diagrams.js");
          const figs = /\.docx$/i.test(String(b.name)) ? (await DG.docxImages(buf).catch(() => [])).map((x) => ({ ...x, labels: DG.diagramLabels(x.name, x.data), size: x.data.length })) : [];
          const doc = LIB.parseDocument({ name: String(b.name).slice(0, 120), text, format, source: "upload", sourceRef: { by: who, file: String(b.name).slice(0, 120) }, diagrams: figs });
          if (!doc.chunks.length) return sendJson(res, 400, { error: "No text found in the file" });
          await LIB.saveDocument(doc, { embed: await sopEmbedFn() });
          if (figs.length) await LIB.saveAssets(doc.id, figs.map((x) => LIB.prepareAsset(doc.id, { ...x, origin: "word" })).filter(Boolean), { origin: "word" });
          return sendJson(res, 200, { id: doc.id, title: doc.title, kind: doc.kind, sections: doc.sections.length, steps: doc.steps.length, diagrams: figs.length, status: doc.status });
        }
        // SOP updates proposed from incidents: list, the updated .md, approve / reject.
        if (url.pathname.startsWith("/api/sop-library/proposals")) {
          const all = (await LIB.getEval("proposals", [])) || [];
          if (url.pathname === "/api/sop-library/proposals" && req.method === "GET") {
            const docs = new Map((await LIB.listDocuments()).map((d) => [d.id, d]));
            return sendJson(res, 200, { proposals: all.filter((p) => { const d = docs.get(p.docId); return d && GUARD.canRead(d, reader); }).reverse().slice(0, 50), canManage: checkPermission(req, "manage") });
          }
          const pm2 = url.pathname.match(/^\/api\/sop-library\/proposals\/([\w-]+)(\.md|\/decide)$/);
          const prop = pm2 ? all.find((p) => p.id === pm2[1]) : null;
          const doc = prop ? await LIB.getDocument(prop.docId) : null;
          if (!prop || !doc || !GUARD.canRead(doc, reader)) return sendJson(res, 404, { error: "Proposal not found" });
          const md = RAG.sopMarkdownWith(doc, prop.additions);
          if (pm2[2] === ".md") { res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename=${doc.id.replace(/[^\w.-]+/g, "_")}.md` }); return res.end(md); }
          if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
          if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Approving SOP updates needs the Admin role" });
          const b = await readJsonBody(req).catch(() => ({}));
          let status = b.approve ? "accepted" : "rejected";
          if (b.approve && ["upload", "drafted"].includes(doc.source)) {
            // An SOP kept in the product is updated in place; one from Git or ServiceNow is changed at its source.
            const next = LIB.parseDocument({ name: `${doc.id}.md`, text: md, source: doc.source, sourceRef: doc.sourceRef, updatedAt: new Date().toISOString() });
            await LIB.saveDocument({ ...next, raw: md }, { embed: await sopEmbedFn() });
            status = "applied";
          }
          const list = all.map((p) => (p.id === prop.id ? { ...p, status, decidedBy: who, decidedAt: new Date().toISOString() } : p));
          await LIB.setEval("proposals", list);
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `SOP update for ${doc.id} ${status}`, details: { proposal: prop.id, reasons: prop.reasons }, username: who, source: "sop-library" }).catch(() => {});
          return sendJson(res, 200, { status, inSource: status === "accepted" ? (doc.sourceRef?.url || doc.source) : null });
        }
        // Retrieval quality test: results, history, the report, and the admin's own cases.
        if (url.pathname.startsWith("/api/sop-library/quality")) {
          const EV = await import("./services/rag-eval.js");
          const runs = (await LIB.getEval("runs", [])) || [];
          const last = runs[runs.length - 1] || null;
          if (url.pathname === "/api/sop-library/quality" && req.method === "GET") {
            return sendJson(res, 200, { last, history: runs.map((x) => ({ at: x.at, by: x.by, top1: x.overall?.top1, top5: x.overall?.top5, noSop: x.overall?.noSop?.correct ?? null, confidentlyWrong: x.overall?.confidentlyWrong, cases: x.overall?.cases, method: x.method })),
              cases: ((await LIB.getEval("cases", [])) || []).length, groups: EV.GROUP_LABEL, running: !!_sopQualityRunning, canManage: checkPermission(req, "manage") });
          }
          if (url.pathname === "/api/sop-library/quality/run" && req.method === "POST") {
            if (enforceRateLimit(req, res, { burst: 2, refillPerSec: 0.01 })) return;
            return sendJson(res, 200, await sopQualityRun({ by: who }));
          }
          if (url.pathname === "/api/sop-library/quality/report.md" && req.method === "GET") {
            if (!last) return sendJson(res, 404, { error: "No test run yet" });
            res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename=sop-retrieval-quality-${String(last.at).slice(0, 10)}.md` });
            return res.end(EV.reportMarkdown(last, { library: last.library }));
          }
          const cm = url.pathname.match(/^\/api\/sop-library\/quality\/cases(?:\/([\w.-]+))?$/);
          if (cm) {
            const list = (await LIB.getEval("cases", [])) || [];
            if (req.method === "GET" && !cm[1]) return sendJson(res, 200, { cases: list });
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Test cases need the Admin role" });
            if (req.method === "POST" && !cm[1]) {
              const b = await readJsonBody(req).catch(() => null);
              const err = EV.validCase(b);
              if (err) return sendJson(res, 400, { error: err });
              const c = { id: `c${Date.now().toString(36)}`, group: "yours", incident: { title: String(b.incident.title || "").slice(0, 300), rule: b.incident.rule || undefined, signal: b.incident.signal || undefined, namespace: b.incident.namespace || undefined, target: b.incident.target || undefined },
                expect: b.expect.none ? { none: true } : { doc: String(b.expect.doc).slice(0, 120) }, by: who, at: new Date().toISOString() };
              await LIB.setEval("cases", [...list, c].slice(-500));
              return sendJson(res, 200, c);
            }
            if (req.method === "DELETE" && cm[1]) { await LIB.setEval("cases", list.filter((x) => x.id !== cm[1])); return sendJson(res, 200, { ok: true }); }
            return sendJson(res, 405, { error: "Method not allowed" });
          }
          return sendJson(res, 404, { error: "Not found" });
        }
        // Diagrams of a document: list, image, attach (Admin), remove (Admin).
        const am = url.pathname.match(/^\/api\/sop-library\/doc\/([^/]+)\/(assets|asset\/([a-f0-9]{20}))$/);
        if (am) {
          const id = decodeURIComponent(am[1]);
          const doc = await LIB.getDocument(id);
          if (!doc || !GUARD.canRead(doc, reader)) return sendJson(res, 404, { error: "Document not found" });
          if (am[2] === "assets" && req.method === "GET") return sendJson(res, 200, { assets: await LIB.listAssets(id) });
          if (am[2] === "assets" && req.method === "POST") {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Attaching diagrams needs the Admin role" });
            if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.2 })) return;
            const b = await readJsonBody(req, 4 * 1024 * 1024).catch(() => null);
            if (!b?.name || !b?.contentBase64) return sendJson(res, 400, { error: "name and contentBase64 are required" });
            const a = LIB.prepareAsset(id, { name: String(b.name).slice(0, 120), data: Buffer.from(String(b.contentBase64), "base64"), alt: b.alt, origin: "upload" });
            if (!a) return sendJson(res, 400, { error: "Images (PNG, JPEG, GIF, WebP), SVG or draw.io files up to 2 MB" });
            await LIB.saveAssets(id, [a], { origin: "upload", replace: false });
            const next = await LIB.refreshDiagrams(id);
            const { data, ...meta } = a;
            return sendJson(res, 200, { ...meta, status: next?.status });
          }
          const asset = am[3] ? await LIB.getAsset(id, am[3]) : null;
          if (am[3] && !asset) return sendJson(res, 404, { error: "Diagram not found" });
          if (am[3] && req.method === "GET") {
            const img = /^image\//.test(asset.mime);
            res.writeHead(200, { "Content-Type": asset.mime, "Content-Length": asset.data.length, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=300",
              "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox", "Content-Disposition": `${img ? "inline" : "attachment"}; filename="${asset.name.replace(/[^\w.-]+/g, "_")}"` });
            return res.end(asset.data);
          }
          if (am[3] && req.method === "DELETE") {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Removing diagrams needs the Admin role" });
            await LIB.deleteAsset(id, am[3]); await LIB.refreshDiagrams(id);
            return sendJson(res, 200, { ok: true });
          }
          return sendJson(res, 405, { error: "Method not allowed" });
        }
        // Log signatures of an SOP: approve / reject a proposed one, remove or restore an active one.
        const sg = url.pathname.match(/^\/api\/sop-library\/doc\/([^/]+?)\/signatures\/(T[0-9a-f]{10})$/);
        if (sg && req.method === "POST") {
          if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
          const doc = await LIB.getDocument(decodeURIComponent(sg[1]));
          if (!doc || !GUARD.canRead(doc, reader)) return sendJson(res, 404, { error: "Document not found" });
          const b = await readJsonBody(req).catch(() => ({}));
          const SIG = await import("./services/sop-signatures.js");
          const out = await SIG.decide(doc, sg[2], { action: String(b.action || ""), by: who });
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `SOP ${doc.id} log signature ${sg[2]}: ${b.action}`, details: { template: out.template }, username: who, source: "sop-library" });
          return sendJson(res, 200, { signature: out, signatures: await SIG.signaturesOf(doc) });
        }
        const dm = url.pathname.match(/^\/api\/sop-library\/doc\/([^/]+?)(\.md)?(\/check|\/decide)?$/);
        if (dm) {
          const id = decodeURIComponent(dm[1]);
          const doc = await LIB.getDocument(id);
          if (!doc || !GUARD.canRead(doc, reader)) return sendJson(res, 404, { error: "Document not found" });
          if (dm[2]) { res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename=${id.replace(/[^\w.-]+/g, "_")}.md` }); return res.end(doc.raw || doc.sections.map((x) => `${x.level > 1 ? `${"#".repeat(x.level)} ${x.id.slice(1)}. ` : "# "}${x.heading}\n\n${x.text}`).join("\n\n")); }
          if (dm[3] === "/check" && req.method === "POST") {
            const version = await clusterVersionOf(cluster).catch(() => null);
            const out = await inCluster(cluster, () => RAG.driftCheck(doc, { get: ocpGet, version }));
            _sopDrift.set(`${id}|${clusterKeyOf(cluster)}`, out);
            return sendJson(res, 200, out);
          }
          if (dm[3] === "/decide" && req.method === "POST") {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Approving SOPs needs the Admin role" });
            const b = await readJsonBody(req).catch(() => ({}));
            const out = await LIB.decideDraft(id, { approve: !!b.approve, by: who });
            if (doc.status === "quarantined") logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `SOP ${id} ${b.approve ? "approved after safety review" : "rejected at safety review"}`, details: { findings: (doc.safety?.findings || []).map((f) => `${f.section || ""} ${f.text}`) }, username: who, source: "sop-library" }).catch(() => {});
            return sendJson(res, 200, out);
          }
          if (!dm[3] && req.method === "DELETE") {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Removing documents needs the Admin role" });
            if (doc.source === "git" || doc.source === "servicenow") return sendJson(res, 400, { error: "Remove it from its source; it leaves the library at the next sync" });
            return sendJson(res, 200, { ok: await LIB.deleteDocument(id) });
          }
          if (!dm[3] && req.method === "GET") {
            const SIG = await import("./services/sop-signatures.js");
            return sendJson(res, 200, { ...doc, chunks: undefined, raw: undefined, drift: _sopDrift.get(`${id}|${clusterKeyOf(cluster)}`) || null, signatures: await SIG.signaturesOf(doc).catch(() => doc.signatures || []) });
          }
          return sendJson(res, 405, { error: "Method not allowed" });
        }
        return sendJson(res, 404, { error: "Not found" });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    // ── Automation → Performance ──
    if (url.pathname === "/api/intelligence/performance" && req.method === "GET") {
      try {
        const cluster = requestedCluster(url);
        const days = Math.min(90, Math.max(7, Number(url.searchParams.get("days")) || 30));
        const ORCH = await import("./services/incident-orchestrator.js");
        const AR = await import("./services/auto-remediation.js");
        const FC = await import("./services/forecast.js");
        const PF = await import("./services/performance.js");
        const sessions = await ORCH.allSessionsOf(cluster);
        const st = await AR.getState();
        const trust = AR.trustStatus(await AR.getPolicy(cluster), (st.outcomes || []).filter((o) => !o.cluster || sameCluster(o.cluster, cluster)));
        const { st: fst } = await forecastState(cluster);
        return sendJson(res, 200, PF.performance({ sessions, days, rca: await ORCH.rcaAccuracy({ days, cluster }), ar: await AR.stats({ days, cluster }), trust, fixTypes: AR.FIX_TYPES, forecast: FC.accuracy(fst, sessions) }));
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    // ── Prevent → Coming up ──
    if (url.pathname === "/api/intelligence/forecast" || url.pathname.startsWith("/api/intelligence/forecast/")) {
      try {
        const FC = await import("./services/forecast.js");
        const cluster = requestedCluster(url);
        const ORCH = await import("./services/incident-orchestrator.js");
        if (req.method === "GET" && url.pathname === "/api/intelligence/forecast" && url.searchParams.get("summary") === "1") {
          // Tab counts only: answer from what was last measured (however old) and refresh in the background.
          const k = clusterKeyOf(cluster), hit = _forecastCache.get(k);
          if ((!hit || Date.now() - hit.at > FORECAST_TTL()) && !_forecastWarming.has(k)) { _forecastWarming.add(k); forecastFor(cluster, { fresh: true }).catch(() => {}).finally(() => _forecastWarming.delete(k)); }
          if (!hit) return sendJson(res, 200, { counts: null, pending: true });
          const { st } = await forecastState(cluster);
          const now = Date.now();
          const visible = hit.data.predictions.filter((p) => !st.dismissed[p.id] && !(st.snoozed[p.id] && Date.parse(st.snoozed[p.id]) > now) && !st.prevented[p.id]);
          return sendJson(res, 200, { counts: FC.summarize(visible), at: hit.data.at });
        }
        if (req.method === "GET" && url.pathname === "/api/intelligence/forecast") {
          const data = await forecastFor(cluster, { fresh: url.searchParams.get("fresh") === "1" });
          const { st } = await forecastState(cluster);
          const now = Date.now();
          const visible = data.predictions.filter((p) => !st.dismissed[p.id] && !(st.snoozed[p.id] && Date.parse(st.snoozed[p.id]) > now) && !st.prevented[p.id]);
          const acc = FC.accuracy(st, await ORCH.allSessionsOf(cluster));
          const counts = FC.summarize(visible);
          if (url.searchParams.get("summary") === "1") return sendJson(res, 200, { counts, accuracy: acc, at: data.at });
          return sendJson(res, 200, { predictions: visible, counts, accuracy: acc, errors: data.errors, at: data.at,
            hidden: { snoozed: Object.keys(st.snoozed).filter((id) => Date.parse(st.snoozed[id]) > now).length, dismissed: Object.keys(st.dismissed).length },
            settings: { soonHours: FC.SOON_HOURS(), minConfidence: FC.MIN_CONFIDENCE() } });
        }
        const am = url.pathname.match(/^\/api\/intelligence\/forecast\/act$/);
        if (am && req.method === "POST") {
          if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.1 })) return;
          const b = await readJsonBody(req).catch(() => ({}));
          const action = String(b.action || ""), id = String(b.id || "");
          const actor = String(b.actor || "operator").slice(0, 80);
          if (!id || !["prevent", "snooze", "dismiss", "restore"].includes(action)) return sendJson(res, 400, { error: "id and action (prevent | snooze | dismiss | restore) are required" });
          const { st, save } = await forecastState(cluster);
          if (action === "snooze") { st.snoozed[id] = new Date(Date.now() + Math.min(72, Math.max(1, Number(b.hours) || 4)) * 3600_000).toISOString(); await save(st); return sendJson(res, 200, { ok: true, until: st.snoozed[id] }); }
          if (action === "dismiss") { st.dismissed[id] = { at: new Date().toISOString(), by: actor, reason: String(b.reason || "").slice(0, 200) }; await save(st); return sendJson(res, 200, { ok: true }); }
          if (action === "restore") { delete st.dismissed[id]; delete st.snoozed[id]; await save(st); return sendJson(res, 200, { ok: true }); }
          // Prevent now: the incident pipeline (root cause, ticket, sized fix, dry run), then apply it with this person's approval.
          const p = (await forecastFor(cluster)).predictions.find((x) => x.id === id);
          if (!p) return sendJson(res, 404, { error: "This prediction is no longer current — refresh" });
          if (!p.detect || !p.suggestion?.canPrevent) return sendJson(res, 400, { error: "No automatic prevention for this one: " + (p.advice || "follow the suggestion") });
          const detection = { signature: `${p.detect.rule}:${p.namespace}:${p.workload}`, title: `Predicted: ${p.title} in ${p.eta}`, severity: p.hours != null && p.hours <= 1 ? "critical" : "warning",
            rule: p.detect.rule, signal: p.detect.signal, signals: [p.detect.signal], namespace: p.namespace, target: p.workload, container: p.container || p.detect.container || undefined,
            kind: p.kind === "storage" ? "pvc" : "pod", evidence: p.signals.map((x) => `${x.label}: ${x.text}`), predicted: true, dwellMinutes: 0 };
          const session = await inCluster(cluster, () => ORCH.promoteDetection(detection, { cluster, actor, unattended: false }));
          if (!session) return sendJson(res, 502, { error: "The cluster is not reachable" });
          let applied = false;
          if (session.state === "awaiting_approval" && session.dryRunOk && b.apply !== false) {
            await inCluster(cluster, () => ORCH.approveSession(session.id, { actor }));
            applied = true;
          }
          st.prevented[id] = { at: new Date().toISOString(), by: actor, sessionId: session.id, title: p.title, kind: p.kind, applied };
          await save(st);
          _forecastCache.delete(clusterKeyOf(cluster));
          return sendJson(res, 200, { ok: true, applied, sessionId: session.id, state: session.state, command: session.remediation?.command || null,
            note: applied ? "Fix approved and being applied — follow it in Needs you" : session.remediation?.command ? "Fix prepared — approve it in Needs you" : (session.escalationReason || "An incident was opened for a person to decide") });
        }
        return sendJson(res, 405, { error: "Method not allowed" });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    // ── End to end: All incidents (filters, CSV), resolved in the last 24 h, status timeline ──
    if (req.method === "GET" && (url.pathname === "/api/intelligence/incidents" || url.pathname === "/api/intelligence/incidents/resolved" || /^\/api\/intelligence\/incident-sessions\/[\w-]+\/lifecycle$/.test(url.pathname))) {
      try {
        const ORCH = await import("./services/incident-orchestrator.js");
        const IS = await import("./services/incident-status.js");
        const verifyOf = parseInt(process.env.INCIDENT_VERIFY_ATTEMPTS || "12", 10);
        const lm = url.pathname.match(/incident-sessions\/([\w-]+)\/lifecycle$/);
        if (lm) {
          const s = await ORCH.getIncidentSession(lm[1]);
          if (!s) return sendJson(res, 404, { error: "Incident not found" });
          return sendJson(res, 200, IS.lifecycle(s, { verifyOf }));
        }
        const all = await ORCH.allSessionsOf(requestedCluster(url));
        if (url.pathname.endsWith("/resolved")) return sendJson(res, 200, IS.resolvedRecently(all, { hours: Math.min(168, Math.max(1, Number(url.searchParams.get("hours")) || 24)) }));
        const p = (k) => url.searchParams.get(k) || null;
        const out = IS.listIncidents(all, { status: p("status"), severity: p("severity"), days: Number(p("days")) || null, q: String(p("q") || "").slice(0, 100) });
        if (p("format") === "csv") {
          res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename=incidents-${requestedCluster(url)}.csv` });
          return res.end(IS.toCsv(out.rows));
        }
        return sendJson(res, 200, { ...out, keepClosedDays: parseInt(process.env.INCIDENT_KEEP_CLOSED_DAYS || "7", 10), archiveDays: parseInt(process.env.INCIDENT_ARCHIVE_DAYS || "90", 10) });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    // ── Incident insights (one incident) and recurring problems (one cluster) ──
    {
      const insM = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/(insights|insights\/refresh|ask)$/);
      if (insM) {
        try {
          const ORCH = await import("./services/incident-orchestrator.js");
          const INS = await import("./services/incident-insights.js");
          const s = await ORCH.getIncidentSession(insM[1]);
          if (!s) return sendJson(res, 404, { error: "Incident not found" });
          if (insM[2] === "ask") {
            if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
            if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.1 })) return;
            const b = await readJsonBody(req).catch(() => ({}));
            const question = String(b.question || "").slice(0, 500).trim();
            if (!question) return sendJson(res, 400, { error: "question required" });
            return sendJson(res, 200, await incidentAsk(s, question));
          }
          const all = await ORCH.allSessionsOf(s.cluster);
          const rec = INS.recurrence(all, s, { sameCluster });
          if (rec.occurrences.length) rec.occurrences[rec.occurrences.length - 1].current = s.id === rec.occurrences[rec.occurrences.length - 1].id;
          let deps = null;
          if (s.namespace && s.target) {
            deps = await dependsCached(s.cluster, s.namespace, s.target);
            // What the SOP library says about each service and link of the application (cards, architecture).
            if (deps?.impact) {
              try {
                const LIB = await import("./services/sop-library.js");
                const GUARD = await import("./services/sop-guard.js");
                const DK = await import("./services/dep-knowledge.js");
                const reader = sopReader(req);
                deps = { ...deps, knowledge: DK.impactKnowledge(deps.impact, (await LIB.listDocuments()).filter((x) => GUARD.canRead(x, reader)), s.namespace) };
              } catch { /* knowledge optional */ }
            }
          }
          let ai = s.insightsAI || null;
          const stale = !ai || insM[2] === "insights/refresh" || (ai.occurrences !== rec.count);
          if (stale && req.method === "POST") { // the panel asks for the AI part separately, so it opens at once
            ai = await incidentNarrative(s, rec, deps?.error ? null : deps).catch((e) => ({ error: e.message }));
            if (ai && !ai.error) await ORCH.saveInsights(s.id, { insightsAI: { ...ai, occurrences: rec.count }, recurrenceWhy: ai.whyRecurring || null });
          }
          const { kvStore } = await import("./utils/kv-store.js");
          const probs = (await kvStore.get("problem_records").catch(() => null)) || {};
          const pkey = `${String(s.cluster || "local").toLowerCase()}|${INS.problemOf(s.signature)}`;
          return sendJson(res, 200, {
            id: s.id, title: s.title, cluster: s.cluster, severity: s.severity, state: s.state,
            warroom: s.warroom || [], warroomSummary: s.warroomSummary || null, statusUpdate: s.statusUpdate || null,
            investigation: s.investigation || null, incidentNumber: s.incidentNumber || null,
            timeline: INS.timeline(s), recurrence: rec, prediction: INS.predict(s, rec),
            narrative: ai, depends: deps, problem: probs[pkey] || null,
            graph: { label: `knowledge graph · ${clusterKeyOf(s.cluster) === "local" ? "this cluster" : s.cluster}${deps?.at ? ` · built ${new Date(deps.at).toLocaleTimeString()}` : ""}${process.env.NEO4J_URL ? " · synced to Neo4j" : ""}` },
            rca: { before: true, after: !!(s.verification || s.resolvedAt) },
            // For the incident page tabs (Root cause · Fix).
            session: { id: s.id, namespace: s.namespace, target: s.target, rca: s.rca || null, rcaFeedback: s.rcaFeedback || null, rootCauseRejected: s.rootCauseRejected || null,
              gitops: s.gitops || null, remediation: s.remediation || null, dryRunOk: !!s.dryRunOk, verification: s.verification || null, stability: s.stability || null,
              beforeSnapshot: s.beforeSnapshot || null, afterSnapshot: s.afterSnapshot || null, approvedBy: s.approvedBy || null, autoApproved: !!s.autoApproved,
              changeId: s.changeId || null, escalationReason: s.escalationReason || null, terminal: s.terminal || null, policyDecision: s.policyDecision || null, sopPlan: s.sopPlan || null, simulation: s.simulation || null },
          });
        } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
      }
      if (url.pathname === "/api/intelligence/recurring" || url.pathname.startsWith("/api/intelligence/recurring/")) {
        try {
          const ORCH = await import("./services/incident-orchestrator.js");
          const INS = await import("./services/incident-insights.js");
          const rc = requestedCluster(url);
          const days = Math.max(7, Math.min(90, Number(url.searchParams.get("days")) || 30));
          const { kvStore } = await import("./utils/kv-store.js");
          const probs = (await kvStore.get("problem_records").catch(() => null)) || {};
          const list = INS.recurringProblems(await ORCH.allSessionsOf(rc), { cluster: rc, days, sameCluster })
            .map((p) => ({ ...p, problem: probs[`${clusterKeyOf(rc)}|${p.key}`] || null }));
          if (req.method === "GET" && url.pathname === "/api/intelligence/recurring") {
            return sendJson(res, 200, { cluster: rc, days, problems: list, autoProblemAfter: problemAutoAfter(), servicenow: !!process.env.SERVICENOW_INSTANCE });
          }
          if (req.method === "GET" && url.pathname === "/api/intelligence/recurring/report") {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename=ai-operations-weekly-${rc}.txt` });
            return res.end(INS.weeklyReport({ cluster: rc, problems: list.map((p) => ({ ...p, problemNumber: p.problem?.number })), stats: await weekStats(rc) }));
          }
          if (req.method === "POST" && url.pathname === "/api/intelligence/recurring/problem") {
            if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
            const b = await readJsonBody(req).catch(() => ({}));
            const p = list.find((x) => x.key === b.key);
            if (!p) return sendJson(res, 404, { error: "No such recurring problem" });
            return sendJson(res, 200, await raiseProblem(rc, p, { by: req.user?.name || "operator" }));
          }
          return sendJson(res, 405, { error: "Method not allowed" });
        } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
      }
    }
    // ── Autonomy: fix simulation · change risk · service levels · war room · learning loop · agents ──
    if (/^\/api\/intelligence\/(incident-sessions\/[\w-]+\/(simulate|warroom|status-update)|change-risk|slo|learning|agents)(\/|$)/.test(url.pathname)) {
      const ORCH = await import("./services/incident-orchestrator.js");
      const rc = requestedCluster(url);
      const who = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      const { kvStore } = await import("./utils/kv-store.js");
      try {
        const sm = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/(simulate|warroom|status-update)$/);
        if (sm) {
          const s = await ORCH.getIncidentSession(sm[1]);
          if (!s) return sendJson(res, 404, { error: "Incident not found" });
          if (sm[2] === "simulate") {
            if (req.method === "GET") return sendJson(res, 200, s.simulation || null);
            return sendJson(res, 200, await simulateIncidentFix(s, url));
          }
          if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
          if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
          const b = await readJsonBody(req).catch(() => ({}));
          if (sm[2] === "warroom") return sendJson(res, 200, { warroom: await ORCH.warRoomSay(s.id, { who, text: String(b.text || "").slice(0, 800) }) });
          if (b.action === "draft") {
            const r = await engineJSON(s.cluster, { ...engineCtx(s), system: "You write short, calm customer status updates for an IT service. No internal names, hosts, commands or blame. Output JSON only.",
              prompt: `Incident: ${s.title}. Impact: ${s.rca?.impact || s.signal}. State: ${s.state}${s.resolvedAt ? ` (resolved ${s.resolvedAt})` : ""}. Started: ${s.detectedAt}.\nWrite a 1-2 sentence status update for customers (what was affected, current status, no technical detail). JSON: {"text": "..."}` });
            if (!r?.text) return sendJson(res, 503, { error: "No AI model answered" });
            return sendJson(res, 200, await ORCH.setStatusUpdate(s.id, { text: r.text, draftedAt: new Date().toISOString(), engine: r.engine, publishedBy: null }));
          }
          if (b.action === "publish") return sendJson(res, 200, await ORCH.setStatusUpdate(s.id, { text: String(b.text || s.statusUpdate?.text || "").slice(0, 600), publishedBy: who, publishedAt: new Date().toISOString() }));
          return sendJson(res, 400, { error: "action must be draft or publish" });
        }
        if (url.pathname.startsWith("/api/intelligence/change-risk")) return await changeRiskRoute(req, res, url, rc, who);
        if (url.pathname === "/api/intelligence/slo") {
          if (req.method === "GET") return sendJson(res, 200, await sloStatus(rc));
          if (req.method !== "PUT") return sendJson(res, 405, { error: "Method not allowed" });
          if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Admins only" });
          const SLO = await import("./services/slo.js");
          const defs = SLO.validate((await readJsonBody(req).catch(() => ({}))).services);
          const all = (await kvStore.get("slo_defs").catch(() => null)) || {};
          all[clusterKeyOf(rc)] = defs; await kvStore.set("slo_defs", all);
          return sendJson(res, 200, await sloStatus(rc));
        }
        if (url.pathname.startsWith("/api/intelligence/learning")) {
          const LL = await import("./services/learning-loop.js");
          if (req.method === "GET") {
            await learningObserve(rc).catch(() => {});
            const sessions = await ORCH.allSessionsOf(rc);
            return sendJson(res, 200, { items: await LL.list(clusterKeyOf(rc)), trend: LL.autonomyTrend(sessions), promoteAfter: LL.PROMOTE_AFTER() });
          }
          if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
          const b = await readJsonBody(req).catch(() => ({}));
          if (url.pathname === "/api/intelligence/learning/adopt") {
            const s = await ORCH.getIncidentSession(b.sessionId);
            const pf = s?.insightsAI?.permanentFix;
            if (!s || !pf) return sendJson(res, 400, { error: "Open Insights first: there is no permanent fix to adopt yet" });
            const INS = await import("./services/incident-insights.js");
            const item = await LL.adopt({ cluster: clusterKeyOf(s.cluster), problemKey: INS.problemOf(s.signature), title: pf.title, detail: pf.detail, gitChange: pf.gitChange, from: s.incidentNumber || s.id, by: who });
            // The fix also becomes knowledge the root cause engine can use (learned on this cluster).
            try { const { recordResolution } = await import("./services/knowledge-base.js"); await recordResolution({ type: s.rule || "incident", resourcePattern: s.target || "*", namespacePattern: s.namespace || "*", symptoms: s.signal || s.title, rootCause: s.rca?.rootCause || "", resolution: `${pf.title}: ${pf.detail}`, commands: pf.gitChange || "", tags: ["learned", "permanent-fix"], cluster: s.cluster }); } catch { /* KB optional */ }
            return sendJson(res, 200, item);
          }
          const lm = url.pathname.match(/^\/api\/intelligence\/learning\/(L[a-z0-9]+)$/);
          if (lm) { if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Admins only" }); return sendJson(res, 200, await LL.decide(lm[1], { approve: !!b.approve, by: who })); }
          return sendJson(res, 404, { error: "Unknown learning action" });
        }
        if (url.pathname === "/api/intelligence/agents") {
          const AN = await import("./services/agent-network.js");
          let gitConfigured = false; try { gitConfigured = (await import("./services/remediation/git-providers.js")).gitStatus().some((g) => g.configured); } catch { /* none */ }
          let channels = []; try { channels = (await import("./services/notifications.js")).getChannels() || []; } catch { /* none */ }
          const sessions = (await ORCH.allSessionsOf(rc)).filter((x) => (x.agentLog || []).length).sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0)).slice(0, 20);
          return sendJson(res, 200, { agents: AN.agents(process.env, { gitConfigured, channels }), conversations: sessions.map((x) => ({ id: x.id, title: x.title, incidentNumber: x.incidentNumber, severity: x.severity, state: x.state, log: x.agentLog })) });
        }
        return sendJson(res, 404, { error: "Unknown action" });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    // Memory sizing data check: the same Prometheus queries an OOM fix uses, for one workload.
    if (url.pathname === "/api/intelligence/sizing-check" && req.method === "GET") {
      try {
        const { sizingCheck } = await import("./services/incident-orchestrator.js");
        const q = (k) => url.searchParams.get(k) || "";
        if (!q("namespace") || !q("workload")) return sendJson(res, 400, { error: "namespace and workload are required" });
        return sendJson(res, 200, await sizingCheck({ cluster: requestedCluster(url), namespace: q("namespace"), workload: q("workload"), container: q("container") || null }));
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    // ── Investigation (per incident) ──
    {
      const im = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/investigation(\.md)?$/);
      if (im) {
        try {
          const ORCH = await import("./services/incident-orchestrator.js");
          const s = await ORCH.getIncidentSession(im[1]);
          if (!s) return sendJson(res, 404, { error: "Incident not found" });
          if (im[2]) {
            if (!s.investigation) return sendJson(res, 404, { error: "No investigation yet" });
            res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename=investigation-${s.incidentNumber || s.id}.md` });
            return res.end(investigationMd(s, s.investigation));
          }
          if (req.method === "GET") return sendJson(res, 200, s.investigation || null);
          if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
          if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.05 })) return;
          return sendJson(res, 200, await runInvestigation(s));
        } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
      }
    }
    // ── Incident dependencies: where else the image runs · what's inside it · package search · use another cluster's value ──
    {
      const dm = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/(image-usage|image-inside|use-memory)$/);
      if (dm || url.pathname === "/api/intelligence/package-usage") {
        try {
          if (url.pathname === "/api/intelligence/package-usage") {
            const name = (url.searchParams.get("name") || "").trim(), version = (url.searchParams.get("version") || "").trim();
            if (!name) return sendJson(res, 400, { error: "name required" });
            return sendJson(res, 200, await fleetPackageUsage([version ? `${name}@${version}` : name]));
          }
          const ORCH = await import("./services/incident-orchestrator.js");
          const s = await ORCH.getIncidentSession(dm[1]);
          if (!s) return sendJson(res, 404, { error: "Incident not found" });
          const kc = (c) => (sameCluster(c, "local") ? "local" : c);
          const dep = await graphAsk(kc(s.cluster), `/api/graph/depends?ns=${encodeURIComponent(s.namespace)}&name=${encodeURIComponent(s.target)}`).catch(() => null);
          const image = dep?.image || null;
          if (dm[2] === "image-usage") return sendJson(res, 200, await imageAcrossFleet(s, image));
          if (dm[2] === "image-inside") {
            if (!image) return sendJson(res, 200, { found: false, note: "The workload's image is not in the knowledge graph yet" });
            const inside = await graphAsk(kc(s.cluster), `/api/graph/image-inside?image=${encodeURIComponent(image)}&ns=${encodeURIComponent(s.namespace)}&workload=${encodeURIComponent(s.target)}`);
            if (inside?.found) {
              const names = [...new Set([...(inside.key || []).map((p) => `${p.name}@${p.version}`)])].slice(0, 8);
              inside.fleet = names.length ? await fleetPackageUsage(names) : null;
            }
            return sendJson(res, 200, inside);
          }
          if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
          if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
          const b = await readJsonBody(req).catch(() => ({}));
          return sendJson(res, 200, await ORCH.useMemoryFrom(s.id, { limit: String(b.limit || ""), from: String(b.from || "").slice(0, 120), by: req.user?.name || "operator" }));
        } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
      }
    }
    // ── Root cause engine (per cluster): Auto / Azure OpenAI / Private AI Factory ──
    if (url.pathname === "/api/intelligence/rca-engine" || url.pathname === "/api/intelligence/rca-engine/test") {
      const RCAE = await import("./services/rca-engine.js");
      const rc = requestedCluster(url);
      try {
        if (req.method === "GET" && url.pathname === "/api/intelligence/rca-engine") {
          const { rcaAccuracy } = await import("./services/incident-orchestrator.js");
          return sendJson(res, 200, { settings: await RCAE.getSettings(rc), availability: await RCAE.availability(), accuracy: await rcaAccuracy({ days: 30, cluster: rc }), canManage: checkPermission(req, "manage"), cluster: rc });
        }
        if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Admins only" });
        if (req.method === "PUT" && url.pathname === "/api/intelligence/rca-engine") {
          const b = await readJsonBody(req).catch(() => ({}));
          const out = await RCAE.saveSettings(rc, b);
          logAuditTrailEvent({ type: "config_change", severity: "info", title: `Root cause engine for ${rc}: ${out.engine}`, details: out, username: req.user?.name || "admin", source: "ai-operations" }).catch(() => {});
          return sendJson(res, 200, { settings: out });
        }
        if (req.method === "POST" && url.pathname === "/api/intelligence/rca-engine/test") {
          if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.05 })) return;
          const { classifyJSON } = await import("./services/llm.js");
          const out = {};
          for (const eng of ["azure", "private"]) {
            const o = await RCAE.optsFor(eng);
            if (!o) { out[eng] = { ok: false, error: "not configured" }; continue; }
            const t = Date.now();
            try {
              const r = await Promise.race([classifyJSON({ prompt: 'Reply with {"ok": true}', maxTokens: 20, ...o }), new Promise((_, j) => setTimeout(() => j(new Error("timed out after 30 s")), 30_000))]);
              out[eng] = { ok: !!r, ms: Date.now() - t, ...(r ? {} : { error: "no answer" }) };
            } catch (e) { out[eng] = { ok: false, ms: Date.now() - t, error: e.message }; }
          }
          return sendJson(res, 200, out);
        }
        return sendJson(res, 405, { error: "Method not allowed" });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    // ── Start fresh (per cluster): preview · run · undo · archive download ──
    if (url.pathname === "/api/intelligence/fresh-start" || url.pathname.startsWith("/api/intelligence/fresh-start/")) {
      const RS = await import("./services/ai-ops-reset.js");
      const cl = requestedCluster(url);
      const who = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      try {
        if (req.method === "GET" && url.pathname === "/api/intelligence/fresh-start") {
          const pv = await RS.preview(cl);
          return sendJson(res, 200, { ...pv, sessions: undefined, records: undefined, canManage: checkPermission(req, "manage") });
        }
        if (req.method === "GET" && url.pathname === "/api/intelligence/fresh-start/archive.csv") {
          const { listArchivedSessions } = await import("./services/incident-orchestrator.js");
          const data = url.searchParams.get("which") === "archived"
            ? { sessions: (await listArchivedSessions({ cluster: cl, limit: 5000 })).map((s) => ({ ...s, detectedAt: s.detectedAt })), records: [] }
            : await RS.preview(cl);
          res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename=ai-operations-${cl}-${new Date().toISOString().slice(0, 10)}.csv` });
          return res.end(RS.toCsv(data));
        }
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Start fresh needs the Admin role" });
        if (enforceRateLimit(req, res, { burst: 2, refillPerSec: 0.02 })) return;
        const b = await readJsonBody(req).catch(() => ({}));
        if (url.pathname === "/api/intelligence/fresh-start") {
          const out = await RS.run(cl, { by: who, recheck: b.recheck !== false, keepWaiting: !!b.keepWaiting });
          logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `AI Operations started fresh on ${cl}: ${out.counts.archivedSessions} incidents and ${out.counts.archivedRecords} register records archived`, details: { id: out.id, counts: out.counts, recheck: out.recheck, servicenow: out.snowInstance }, username: who, source: "ai-operations" }).catch(() => {});
          return sendJson(res, 200, out);
        }
        if (url.pathname === "/api/intelligence/fresh-start/undo") {
          const out = await RS.undo(cl, { by: who });
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `AI Operations fresh start undone on ${cl}: ${out.sessions} incidents and ${out.records} records restored`, details: out, username: who, source: "ai-operations" }).catch(() => {});
          return sendJson(res, 200, out);
        }
        return sendJson(res, 404, { error: "Unknown fresh-start action" });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    if (url.pathname === "/api/intelligence/incident-sessions" && req.method === "GET" && url.searchParams.get("archived") === "1") {
      const { listArchivedSessions } = await import("./services/incident-orchestrator.js");
      return sendJson(res, 200, { sessions: await listArchivedSessions({ cluster: requestedCluster(url) }), archived: true });
    }
    if (url.pathname === "/api/intelligence/incident-sessions" && req.method === "GET") {
      try {
        const { listSessions, ticketBudgetStatus } = await import("./services/incident-orchestrator.js");
        const freshStart = await (await import("./services/ai-ops-reset.js")).lastReset(requestedCluster(url)).catch(() => null);
        const sessions = await listSessions({
          cluster: requestedCluster(url),
          state: url.searchParams.get("state") || undefined,
        });
        const full = url.searchParams.get("full") === "1";
        return sendJson(res, 200, {
          sessions: full ? sessions : sessions.map(lightSession), freshStart: freshStart ? { ...freshStart, records: undefined } : null,
          awaitingApproval: sessions.filter((s) => s.state === "awaiting_approval").length,
          selfHealed: sessions.filter((s) => s.selfHealed).length,
          autoActEnabled: featureFlags.incidentAutoAct(),
          ticketBudget: ticketBudgetStatus(),
        });
      } catch (err) { return sendJson(res, 200, { sessions: [], error: err.message }); }
    }

    // ── VM provisioning (UC-06) ───────────────────────────────────────────
    // Human-initiated by construction. There is deliberately no autonomous
    // path: provisioning consumes quota, addresses, licences and money.
    // ── Containerisation assessment ──────────────────────────────────────
    // The other half of the disposition. The migration analysis answers "can
    // this machine move"; this answers "should it still be a machine", and
    // the two are allowed to disagree — one discovery pass, two destinations,
    // both landing on this cluster.
    //
    // Guest credentials arrive in the body and are used for this request
    // only. Nothing is stored: a credential that can log in to every machine
    // in an estate is a larger liability than the assessment is worth. Sent
    // without one, the endpoint still answers — with every machine marked
    // not assessed, which is the honest result and not an error.
      if (url.pathname === "/api/containerize/assess" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const vms = body.vms || [];
          if (!vms.length) return sendJson(res, 400, { error: "No machines were supplied to assess." });

          const gd = await import("./services/guest-discovery.js");
          const cr = await import("./services/containerization-readiness.js");
          const registry = await import("./services/vcenter-registry.js");
          const mig = await import("./services/vm-migration.js");

          // The same credential resolution the analyse route uses: MTV already
          // holds this provider's vCenter login, so nothing has to be
          // configured twice and the two cannot drift apart.
          const vcStore = await vcSettingsStore().catch(() => ({}));
          const mtv = await withClusterContext(url, async () => mig.checkMtvReadiness()).catch(() => null);
          const sourceProvider = (mtv?.sources || []).find((sp) => sp.uid === body.provider || sp.name === body.provider) || null;
          let vcCfg = await withClusterContext(url, async () => registry.resolveForProvider(
            sourceProvider, vcStore,
            async (name, ns) => ocpGet(`/api/v1/namespaces/${ns}/secrets/${name}`),
          )).catch(() => ({ configured: false, source: "error", reason: null }));

          // Credentials merge rather than replace: a fleet where most machines
          // share one account and a handful have their own is the normal case,
          // and forcing one credential per run would mean running it twice and
          // reconciling the halves by hand. Per-machine keys win over the
          // wildcard, which credentialFor() already resolves in that order.
          const creds = {
            ...(body.guestCredentials || {}),
            ...(body.guestUsername && body.guestPassword
              ? { "*": { username: body.guestUsername, password: body.guestPassword } }
              : {}),
          };
          const haveCreds = Object.keys(creds).length > 0;

          // The button says "accept this certificate for this assessment", and
          // an assessment is more than one request: discovery lists the
          // machines, this reads inside them, and the OS panel reads the
          // cluster. Applying it to only the first left the operator having
          // accepted a certificate and then being refused by it — the worst of
          // both, because they had already made the decision.
          if (body.acceptCertificate === true && vcCfg?.configured) vcCfg = { ...vcCfg, insecure: true };

          const discovery = await gd.discoverGuests(vms, { cfg: vcCfg, guestCredentials: haveCreds ? creds : null });
          const results = cr.scoreSelection(vms, discovery.guests);

          return sendJson(res, 200, {
            results,
            funnel: cr.containerisationFunnel(results),
            verdictLabels: cr.VERDICT_LABEL,
            discovery: {
              source: discovery.source,
              reason: discovery.reason,
              coverage: discovery.coverage,
              credentialSupplied: haveCreds,
              certificateAccepted: body.acceptCertificate === true,
              // Set when the guest read failed on trust, so the console can
              // offer the decision where it is needed rather than making
              // somebody go back a step to find it.
              certificateProblem: Object.values(Object.fromEntries(discovery.guests))
                .some((g) => /certificate|self-signed|verify/i.test(g?.processReason || "")) && body.acceptCertificate !== true,
              // What went wrong, grouped. The console offers a retry for the
              // machines whose credential was rejected without re-reading the
              // ones that answered.
              failures: discovery.coverage?.failures || {},
              retryable: results
                .filter((r) => {
                  const g = discovery.guests.get(r.vmId || r.name);
                  return g?.processFailure === "credential-rejected";
                })
                .map((r) => r.name),
              vcenter: vcCfg.url || null,
              credential: vcCfg.source || null,
              provider: sourceProvider?.name || null,
            },
          });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }


      // The step after the verdict: a Containerfile and the manifests that
      // would run the result. It PROPOSES — nothing is built, tagged, pushed or
      // deployed — and it refuses for any machine the assessment did not clear,
      // because a scaffold generated from no data is a guess wearing YAML.
      if (url.pathname === "/api/containerize/plan" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const results = body.results || [];
          if (!results.length) return sendJson(res, 400, { error: "No assessed machines were supplied. Run the assessment first." });
          const plan = await import("./services/containerization-plan.js");
          return sendJson(res, 200, plan.proposeForSelection(results, {
            namespace: body.namespace || null, appName: body.appName || null,
          }));
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

    // ── Red Hat MTA, and the build layer ────────────────────────────────
    // The customer's own toolchain does the analysis and the building. MTA
    // reports what is wrong inside the code and carries Red Hat's name; the
    // agent reports what is wrong around it. Neither produces both columns,
    // and they are deliberately never blended into one score.
      // Every layer, probed against this cluster. The first version of the
      // toolchain table drew four of its five rows green from a literal, which
      // is worse than omitting them: a green dot on the one panel whose whole
      // purpose is to be checkable.
      // Where the machines come from. MTV is no longer required for an
      // ASSESSMENT — requiring a migration operator before a customer may be
      // told which of their machines are Tomcats is the wrong dependency, and
      // Red Hat's own MTA models this as a "source platform" rather than as a
      // dependency on a migration product.
      //
      // Order: a configured vCenter directly, then MTV's inventory when the
      // operator happens to be installed, then a supplied list.
      if (url.pathname === "/api/containerize/inventory" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);

          // 3. Supplied outright — an estate that is neither, or not VMware.
          if (Array.isArray(body.vms) && body.vms.length) {
            return sendJson(res, 200, { vms: body.vms, source: "supplied", reason: null,
              note: "Machines were supplied by the caller. Nothing was discovered." });
          }

          const registry = await import("./services/vcenter-registry.js");
          const inv = await import("./services/vcenter-inventory.js");
          const vcStore = await vcSettingsStore().catch(() => ({}));

          // 2. MTV, when present — only to borrow the credential it holds.
          let cfg = null, via = null;
          if (body.provider) {
            const mig = await import("./services/vm-migration.js");
            const mtv = await withClusterContext(url, async () => mig.checkMtvReadiness()).catch(() => null);
            const sp = (mtv?.sources || []).find((x) => x.uid === body.provider || x.name === body.provider) || null;
            if (sp) {
              cfg = await withClusterContext(url, async () => registry.resolveForProvider(
                sp, vcStore, async (name, ns) => ocpGet(`/api/v1/namespaces/${ns}/secrets/${name}`),
              )).catch(() => null);
              via = `MTV provider ${sp.name}`;
            }
          }
          // 1. A vCenter configured on this product, needing no operator at all.
          if (!cfg?.configured) {
            cfg = registry.resolveVcenter(null, vcStore);
            via = cfg?.configured ? "a vCenter configured on this product" : via;
          }
          if (!cfg?.configured) {
            return sendJson(res, 200, {
              vms: [], source: "none",
              reason: "No vCenter is configured and no MTV provider was named. Configure a vCenter, or install MTV and pick its provider, or supply the machine list.",
            });
          }

          // An explicit, per-request decision to accept a certificate this pod
          // cannot verify. Deliberately NOT a stored setting: a trust decision
          // that outlives the conversation in which it was made is how a lab
          // shortcut ends up in production. It applies to this call only.
          if (body.acceptCertificate === true) {
            cfg = { ...cfg, insecure: true };
            via = `${via || "vCenter"} — certificate accepted for this request only`;
          }
          const out = await inv.listVcenterInventory({ cfg, search: body.search || "", limit: body.limit || 2000 });
          return sendJson(res, 200, {
            ...out, via,
            // So the console can offer the override at the moment it is needed
            // rather than making somebody find a setting.
            certificateProblem: /certificate|self-signed|verify/i.test(out.reason || "") && body.acceptCertificate !== true,
            insecure: cfg.insecure === true,
          });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // ── CSV in and out ───────────────────────────────────────────────
      // How half of this work actually arrives: an estate that is not VMware,
      // a vCenter nobody will hand over credentials for this quarter, or a
      // list a customer has maintained in Excel for nine years.
      if (url.pathname === "/api/containerize/machines.csv" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const csv = await import("./services/machine-csv.js");
          const out = body.template
            ? csv.csvTemplate()
            : csv.toMachineCsv(body.vms || [], {
              note: "Machines to assess. Edit and import this file back.",
              source: body.source || null, at: new Date().toISOString().slice(0, 16).replace("T", " "),
            });
          res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="machines.csv"` });
          return res.end(out);
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      if (url.pathname === "/api/containerize/machines/import" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          if (!body.csv) return sendJson(res, 400, { error: "Send the file contents as `csv`." });
          const csv = await import("./services/machine-csv.js");
          return sendJson(res, 200, { ...csv.parseMachineCsv(body.csv), source: "csv" });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // ── The discovery manifest, in MTA's shape ───────────────────────
      if (url.pathname === "/api/containerize/manifest" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const dm = await import("./services/discovery-manifest.js");
          const entries = (body.entries || []).length ? body.entries
            : (body.results || []).map((r) => ({ vcenter: body.vcenter || null, vm: { name: r.name }, guest: {}, result: r }));
          if (!entries.length) return sendJson(res, 400, { error: "Nothing has been assessed yet." });
          return sendJson(res, 200, dm.discoveryManifest(entries, { actor: req.user?.name || "operator" }));
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // ── Into MTA's application inventory ─────────────────────────────
      // The only thing this agent does that changes state in somebody else's
      // system, so it is the only thing that asks twice: without confirm it
      // returns exactly what it would have sent.
      if (url.pathname === "/api/containerize/mta/applications" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const mta = await import("./services/mta-client.js");
          const { payloads, skipped } = mta.applicationsFor(body.results || [], {
            coordinatesByName: body.coordinatesByName || {},
            repositories: body.repositories || {},
            actor: req.user?.name || "tcs-agentic-ai",
          });
          if (!payloads.length) return sendJson(res, 200, { wrote: false, created: [], failed: [], proposed: [], skipped,
            note: "No machine in this assessment is a containerisation candidate, so there is nothing to put in MTA." });

          const ready = await withClusterContext(url, async () => mta.mtaReadiness());
          if (!ready.ok) {
            return sendJson(res, 200, { wrote: false, created: [], failed: [], proposed: payloads, skipped, readiness: ready,
              reason: (ready.blocking || [])[0]?.message || "MTA is not usable on this cluster, so nothing could be written." });
          }
          const out = await mta.pushApplications(ready.hubUrl, payloads, { confirm: body.confirm === true, token: body.token || null });
          return sendJson(res, 200, { ...out, skipped, hubUrl: ready.hubUrl, flavour: ready.flavour });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      if (url.pathname === "/api/containerize/toolchain" && req.method === "GET") {
        try {
          const tc = await import("./services/toolchain-status.js");
          // The agent spans the fleet, so its prerequisites do too. Checking
          // only the cluster the console happens to be pointed at tells an
          // operator their toolchain is fine while three other clusters have
          // no OpenShift Virtualization to land a VM on.
          const wanted = (url.searchParams.get("clusters") || "").split(",").map((x) => x.trim()).filter(Boolean);
          const here = await withClusterContext(url, async () => tc.toolchainStatus());
          if (!wanted.length) return sendJson(res, 200, here);

          const perCluster = [];
          for (const name of wanted) {
            const cUrl = new URL(url.href);
            cUrl.searchParams.set("cluster", name);
            try {
              const one = await withClusterContext(cUrl, async () => tc.toolchainStatus());
              perCluster.push({ cluster: name, ...one });
            } catch (e) {
              perCluster.push({ cluster: name, components: [], capabilities: {}, error: e.message });
            }
          }
          return sendJson(res, 200, { ...here, perCluster });
        } catch (err) { return sendJson(res, 200, { components: [], capabilities: {}, error: err.message }); }
      }

      // ── Fleet-wide, across clusters ─────────────────────────────────────
      // The same vCenter is frequently registered in more than one cluster's
      // MTV — a hub and a DR site, or two teams who each added it. Assessed per
      // cluster, one machine is counted twice and can be a candidate in one run
      // and blocked in another. This assesses each cluster, then merges on a
      // real identity and reports what disagreed rather than smoothing it.
      if (url.pathname === "/api/containerize/fleet" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const targets = body.clusters || [];
          if (!targets.length) return sendJson(res, 400, { error: "Name the clusters to assess, each with the source provider to read." });

          const gd = await import("./services/guest-discovery.js");
          const cr = await import("./services/containerization-readiness.js");
          const fleet = await import("./services/fleet-containerization.js");
          const registry = await import("./services/vcenter-registry.js");
          // Imported here, not borrowed from the /api/migration/ block: this
          // route lives outside it, and reaching for a binding declared in
          // another scope is the "mig is not defined" bug the scope checker
          // exists to catch.
          const mig = await import("./services/vm-migration.js");
          const vcStore = await vcSettingsStore().catch(() => ({}));

          // Credentials resolve per machine, then per cluster, then fleet-wide.
          // A fleet where every cluster is a different environment — production
          // under one service account, DR under another, a lab under a third —
          // is the ordinary case, and one credential for the estate means the
          // run silently fails on every cluster but one.
          const fleetDefault = body.guestUsername && body.guestPassword
            ? { username: body.guestUsername, password: body.guestPassword } : null;
          const credsFor = (t) => {
            const perMachine = { ...(body.guestCredentials || {}), ...(t.guestCredentials || {}) };
            const wildcard = t.guestUsername && t.guestPassword
              ? { username: t.guestUsername, password: t.guestPassword }
              : fleetDefault;
            const merged = { ...perMachine, ...(wildcard ? { "*": wildcard } : {}) };
            return {
              creds: Object.keys(merged).length ? merged : null,
              source: t.guestUsername && t.guestPassword ? "this cluster" : fleetDefault ? "the fleet default" : null,
            };
          };

          const observations = [], perCluster = [];
          for (const t of targets) {
            const cUrl = new URL(url.href);
            cUrl.searchParams.set("cluster", t.cluster);
            const { creds, source: credSource } = credsFor(t);
            const one = { cluster: t.cluster, provider: t.provider || null, machines: 0, reason: null,
              credential: credSource, failures: {}, rejected: [] };
            try {
              const mtv = await withClusterContext(cUrl, async () => mig.checkMtvReadiness());
              const sp = (mtv?.sources || []).find((x) => x.uid === t.provider || x.name === t.provider) || (mtv?.sources || [])[0] || null;
              if (!sp) { one.reason = "No source provider is registered in this cluster's MTV."; perCluster.push(one); continue; }
              one.provider = sp.name;
              one.vcenter = sp.url || null;

              const vms = await withClusterContext(cUrl, async () => mig.discoverVMs(sp.uid, { search: body.search || "" }));
              const selection = (vms || []).slice(0, Math.max(1, body.limit || 200));
              if (!selection.length) { one.reason = "No machines were returned by this provider."; perCluster.push(one); continue; }

              let cfg = await withClusterContext(cUrl, async () => registry.resolveForProvider(
                sp, vcStore, async (name, ns) => ocpGet(`/api/v1/namespaces/${ns}/secrets/${name}`),
              ));
              // Accepted per cluster, or once for the whole run.
              if ((t.acceptCertificate === true || body.acceptCertificate === true) && cfg?.configured) {
                cfg = { ...cfg, insecure: true };
                one.certificateAccepted = true;
              }
              const { guests, coverage } = await gd.discoverGuests(selection, { cfg, guestCredentials: creds });
              const results = cr.scoreSelection(selection, guests);
              one.failures = coverage?.failures || {};
              // Which machines this cluster's credential was wrong for, so the
              // operator can fix ONE cluster rather than re-running the estate.
              one.rejected = selection
                .filter((vm) => guests.get(vm.id || vm.name)?.processFailure === "credential-rejected")
                .map((vm) => vm.name);
              one.read = coverage?.processes || 0;
              for (const [i, vm] of selection.entries()) {
                observations.push({
                  cluster: t.cluster, provider: sp.name, vcenterUrl: sp.url || cfg?.url || null,
                  vm, guest: guests.get(vm.id || vm.name) || null, result: results[i],
                });
              }
              one.machines = selection.length;
            } catch (e) {
              // One unreachable cluster must not lose the rest of the estate.
              one.reason = e.message;
            }
            perCluster.push(one);
          }

          return sendJson(res, 200, {
            ...fleet.fleetAnalysis(observations, { flows: body.flows || null }),
            perCluster,
            verdictLabels: cr.VERDICT_LABEL,
          });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // The document the assessment ends in. CSV for the register people work
      // from, HTML that prints to PDF for the pack that goes to a board.
      if (url.pathname === "/api/containerize/export" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          if (!body.fleet?.machines) return sendJson(res, 400, { error: "Run a fleet assessment first." });
          const rep = await import("./services/containerization-report.js");
          const meta = {
            at: new Date().toISOString().replace("T", " ").slice(0, 16),
            actor: req.user?.name || "operator",
            clusters: body.clusters || [],
            credentialSupplied: body.credentialSupplied === true,
          };
          const format = (body.format || "html").toLowerCase();
          const isCsv = format === "csv";
          const out = isCsv ? rep.toCsv(body.fleet, meta) : rep.toHtml(body.fleet, meta);
          res.writeHead(200, {
            "Content-Type": isCsv ? "text/csv; charset=utf-8" : "text/html; charset=utf-8",
            "Content-Disposition": `attachment; filename="containerisation-assessment.${isCsv ? "csv" : "html"}"`,
          });
          return res.end(out);
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // Guest OS and platform support. The matrix is DATA, dated and
      // overridable; the cluster is EVIDENCE; and the two are reconciled rather
      // than one being trusted alone. No model supplies a support level here —
      // asked whether an OS is supported, a model answers confidently from
      // training data of unknown vintage, and that answer ends up in a business
      // case.
      if (url.pathname === "/api/containerize/os-support" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const os = await import("./services/os-support.js");
          const posture = await withClusterContext(url, async () => os.supportPosture(body.vms || []));
          // The narrative is opt-in and additive. Every figure above it was
          // computed before the model was consulted, and the response says so.
          if (body.advise) {
            const adv = await import("./services/containerization-advice.js");
            posture.advice = await adv.adviseOnAssessment({ posture, fleet: body.fleet || null });
          }
          return sendJson(res, 200, posture);
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      if (url.pathname === "/api/containerize/mta/readiness" && req.method === "GET") {
        try {
          const mta = await import("./services/mta-client.js");
          return sendJson(res, 200, await withClusterContext(url, async () => mta.mtaReadiness()));
        } catch (err) { return sendJson(res, 200, { ok: false, installed: false, blocking: [{ code: "error", message: err.message }] }); }
      }

      // Findings for one application MTA has already analysed. Submitting an
      // artefact is NOT done here: MTA reads a war, a jar or a repository, and
      // this agent executes nothing in a guest, so it has none to give. The
      // artefact comes from a human or a pipeline, and saying so is the honest
      // shape of the handoff.
      if (url.pathname === "/api/containerize/mta/issues" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const mta = await import("./services/mta-client.js");
          const ready = await withClusterContext(url, async () => mta.mtaReadiness());
          if (!ready.ok) return sendJson(res, 200, { ok: false, reason: (ready.blocking[0] || ready.warnings[0])?.message || "MTA is not usable on this cluster.", readiness: ready });
          if (!body.application) return sendJson(res, 400, { error: "Name the application in MTA whose findings you want." });
          const out = await mta.applicationIssues(ready.hubUrl, body.application, { token: body.token || null });
          return sendJson(res, 200, { ok: true, flavour: ready.flavour, ...out });
        } catch (err) { return sendJson(res, 200, { ok: false, reason: err.message }); }
      }

      // The build, on tooling the customer already owns: a BuildConfig with the
      // reviewed Containerfile inline, an ImageStream, and a Tekton pipeline for
      // once there is a repository. Proposed — nothing is built or started.
      if (url.pathname === "/api/containerize/build" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          if (!body.plan?.ok) return sendJson(res, 400, { error: "Supply a build proposal. Run the assessment and propose a build first." });
          const bp = await import("./services/build-pipeline.js");
          return sendJson(res, 200, bp.proposeBuildPipeline(body.plan, { buildNamespace: body.buildNamespace || null }));
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

    // ── UC-10 · VM migration on MTV (Forklift) ──────────────────────────────
    // Read-only up to createPlans; a Plan validates without moving anything;
    // only /migrate moves data, and only for a Plan MTV has marked Ready.
    if (url.pathname.startsWith("/api/migration/")) {
      const mig = await import("./services/vm-migration.js");
      const cluster = url.searchParams.get("cluster") || "local";

      if (url.pathname === "/api/migration/readiness" && req.method === "GET") {
        try {
          const out = await withClusterContext(url, async () => mig.checkMtvReadiness());
          return sendJson(res, 200, out ?? { ok: false, blocking: [{ message: "Selected cluster is not reachable." }] });
        } catch (err) { return sendJson(res, 500, { ok: false, error: err.message }); }
      }

      if (url.pathname === "/api/migration/vms" && req.method === "GET") {
        if (enforceRateLimit(req, res, { burst: 8, refillPerSec: 0.3 })) return;
        try {
          const uid = url.searchParams.get("provider");
          if (!uid) return sendJson(res, 200, { error: "provider (uid) is required" });
          const out = await withClusterContext(url, async () =>
            mig.discoverVMs(uid, { search: url.searchParams.get("search") || "" }));
          return sendJson(res, 200, { vms: out ?? [] });
        } catch (err) { return sendJson(res, 200, { error: err.message, vms: [] }); }
      }

      // Supportability + time estimate for a selection. Read-only.
      if (url.pathname === "/api/migration/assess" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const vms = body.vms || [];
          // Learn this cluster's real throughput from completed migrations
          // rather than quoting a vendor number.
          const throughput = (await withClusterContext(url, async () => mig.clusterThroughput()))
            || { mbps: null, samples: 0, basis: "Selected cluster is not reachable." };
          const vddkCfg = body.provider
            ? await withClusterContext(url, async () => mig.providerVddk(body.provider)).catch(() => null)
            : null;
          const coldVms = vms.filter((v) => (body.strategies || {})[v.name] !== "warm");
          const warmVms = vms.filter((v) => (body.strategies || {})[v.name] === "warm");
          return sendJson(res, 200, {
            supportability: vms.map((v) => mig.assessSupportability(v, { targetFreeGiB: body.targetFreeGiB ?? null })),
            throughput,
            vddk: vddkCfg,
            // The same wave costed both ways, so the choice is a number rather
            // than a documentation link.
            vddkComparison: {
              cold: coldVms.length ? mig.vddkComparison(coldVms, { strategy: "cold", throughputMBps: throughput.mbps, concurrency: body.concurrency || 2, vddkConfigured: vddkCfg?.configured === true }) : null,
              warm: warmVms.length ? mig.vddkComparison(warmVms, { strategy: "warm", throughputMBps: throughput.mbps, concurrency: body.concurrency || 2, vddkConfigured: vddkCfg?.configured === true }) : null,
            },
            estimate: {
              cold: mig.estimateMigration(vms.filter((v) => (body.strategies || {})[v.name] !== "warm"), { strategy: "cold", throughputMBps: throughput.mbps, concurrency: body.concurrency || 2 }),
              warm: mig.estimateMigration(vms.filter((v) => (body.strategies || {})[v.name] === "warm"), { strategy: "warm", throughputMBps: throughput.mbps, concurrency: body.concurrency || 2 }),
            },
          });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // Fleet roll-up for the analysis page: supported vs not, grouped by OS
      // family and distribution, plus suggestions. Read-only, no LLM required.
      if (url.pathname === "/api/migration/analyse" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const vms = body.vms || [];
          const cap = await import("./services/target-capacity.js");
          const store = await import("./services/assessment-store.js");

          // Read the TARGET before judging the source. This agent runs inside
          // the destination cluster, which is the one thing no external
          // assessment tool can see — and node capacity decides whether a
          // migrated VM ever schedules.
          const capacity = await withClusterContext(url, async () => cap.readClusterCapacity())
            .catch(() => null);
          const analysis = mig.analyseFleet(vms, { targetFreeGiB: body.targetFreeGiB ?? null, capacity });
          analysis.capacity = cap.capacityVerdict(vms, capacity);
          // What VMware promises these VMs versus what they will request here.
          // MTV carries no reservations, limits, shares or latency sensitivity
          // across, so the change is invisible unless it is measured.
          const fidelity = await import("./services/resource-fidelity.js");
          analysis.fidelity = fidelity.resourceFidelity(vms);
          // Which machines look like one working system. Inference, labelled as
          // such — it warns when a wave would cut a group in half, and blocks
          // nothing.
          const affinity = await import("./services/affinity.js");
          analysis.affinity = affinity.affinityGroups(vms);
          // ── Advanced analysis — OFF by default ───────────────────────────
          // Application grouping, measured right-sizing and the cost footprint
          // all depend on reading vCenter directly, and every one of them is
          // honest about having nothing to say when it cannot. That honesty is
          // right and it is also three panels of blanks in front of a customer.
          //
          // So they are behind a switch, off unless ADVANCED_ANALYSIS is set.
          // It gates the COMPUTATION, not just the rendering: the vCenter tag
          // and QueryPerf calls are the slow part of this request, and a demo
          // does not want to wait on a SOAP round trip for an answer it is not
          // going to show.
          //
          // Turn it back on with ADVANCED_ANALYSIS=true and restart the pod —
          // no rebuild, and the console follows the flag it is handed.
          analysis.advanced = process.env.ADVANCED_ANALYSIS === "true";
          if (analysis.advanced) {
            // Applications as the SOURCE declares them — vCenter tags, custom
            // attributes, resource pools, folders, or a CMDB when one is wired
            // in. Kept strictly apart from affinity above, which is inference:
            // grouping decides what moves together, and a confident wrong group
            // splits a working system across two platforms for a month.
            const appGroups = await import("./services/application-groups.js");
            // Tags live in vAPI, not in the inventory Forklift mirrors, so an
            // estate that is fully tagged reads as untagged unless the agent
            // asks vCenter itself. Never fatal: a tagging service that will not
            // answer leaves the machines exactly as discovery reported them.
            const tagging = await import("./services/vcenter-tags.js");
            // WHICH vCenter — resolved from the source provider the operator
            // chose at Discover, not from one global setting. An estate with
            // several vCenters would otherwise authenticate against the wrong
            // one and return somebody else's tags.
            const registry = await import("./services/vcenter-registry.js");
            const vcStore = await vcSettingsStore().catch(() => ({}));
            // The provider the operator picked at Discover, with the vCenter URL
            // and credential secret MTV already holds for it.
            const mtv = await withClusterContext(url, async () => mig.checkMtvReadiness()).catch(() => null);
            const sourceProvider = (mtv?.sources || []).find((sp) => sp.uid === body.provider || sp.name === body.provider) || null;
            const vcCfg = await withClusterContext(url, async () => registry.resolveForProvider(
              sourceProvider, vcStore,
              // MTV already holds this provider's credentials; reusing them means
              // nothing has to be configured, and they cannot drift out of step
              // with the ones MTV migrates with.
              async (name, ns) => ocpGet(`/api/v1/namespaces/${ns}/secrets/${name}`),
            )).catch(() => ({ configured: false, source: "error", reason: null }));

            const tagged = await withClusterContext(url, async () => tagging.enrichWithTags(vms, { cfg: vcCfg }))
              .catch(() => ({ vms, source: "error", tagged: 0, reason: null }));
            analysis.applications = appGroups.applicationGroups(tagged.vms, {
              cmdb: body.cmdb || null,
              placement: analysis.capacity?.placement || null,
            });
            analysis.applications.tagSource = {
              source: tagged.source, tagged: tagged.tagged, reason: tagged.reason || vcCfg.reason,
              credential: vcCfg.source || null, vcenter: vcCfg.url || null, provider: sourceProvider?.name || null,
            };
            // What these machines actually use. The agent runs in the
            // destination, so it has no history for a VM still on VMware —
            // whatever cannot be measured gets no recommendation and says so.
            const rs = await import("./services/rightsizing.js");
            const util = await withClusterContext(url, async () =>
              rs.readUtilisation(vms, { supplied: body.utilisation || null, windowDays: body.utilisationDays || 30, vcenterCfg: vcCfg }),
            ).catch(() => ({ source: "none", samples: {}, reason: "Utilisation could not be read." }));
            analysis.rightsizing = {
              ...rs.fleetRightSizing(vms, util.samples || {}),
              source: util.source, basis: util.basis || null, sourceReason: util.reason || null,
            };
            // The business case. Countable figures always; money only when a rate
            // card exists, because nothing reports what a customer pays VMware.
            const tco = await import("./services/tco.js");
            analysis.tco = tco.tcoComparison(vms, analysis.capacity, { rightsizing: analysis.rightsizing });
          }
          // Fleet-level findings and the per-VM method/power call are what the
          // pre-migration report is FOR, so both are produced here rather than
          // behind a second button the operator has to know to press.
          // The report id is minted BEFORE the model is consulted, so every LLM
          // call carries it and the usage can be attributed to this assessment
          // rather than to "some run, some time today".
          const reportId = store.reportId();
          // Whether the source provider has a VDDK image decides both the
          // estimate and whether a vSAN-backed VM can migrate at all.
          const vddk = body.provider
            ? await withClusterContext(url, async () => mig.providerVddk(body.provider)).catch(() => null)
            : null;
          analysis.vddk = vddk;
          const [advice, perVm] = body.suggest === false
            ? [{ source: "skipped", suggestions: [] }, { source: "skipped", advice: [] }]
            : await Promise.all([
                mig.adviseFleet(analysis, { reportId, vddkConfigured: vddk?.configured }),
                mig.adviseMigration(vms, { reportId }),
              ]);
          analysis.ai = mig.aiProvenance([advice.usage, perVm.usage], {
            overrides: perVm.overrides || 0,
            adviceSource: perVm.source, suggestionSource: advice.source,
            // Lets the record tell "no model is configured" apart from "a
            // model was asked and did not answer" — they need different fixes.
            configured: llmEnabled(),
          });
          // Drift against the previous assessment for this source. An estate
          // assessment goes stale in weeks; showing only the current state
          // hides the fact that three machines regressed since sign-off.
          const provider = body.provider || "default";
          const snapshot = store.snapshotOf(analysis, { provider, cluster, id: reportId });
          let drift = null;
          try {
            const prev = await withClusterContext(url, async () => store.loadSnapshot(provider));
            drift = store.diffAssessments(prev, snapshot);
            // Best-effort: a baseline that cannot be written still leaves a
            // perfectly valid assessment on screen.
            await withClusterContext(url, async () => store.saveSnapshot(provider, snapshot));
          } catch { /* first run, or no ConfigMap permission */ }

          return sendJson(res, 200, {
            ...analysis,
            reportId: snapshot.reportId, assessedAt: snapshot.at,
            provider, cluster, actor: req.user?.name || "operator",
            drift,
            suggestions: advice.suggestions, suggestionSource: advice.source, note: advice.note,
            advice: perVm.advice, adviceSource: perVm.source, adviceNote: perVm.note,
          });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // The evidence pack. A migration programme runs on a document that goes
      // to a change board and is read a year later by an auditor — so the same
      // assessment can be exported as a register (CSV) or a printable pack.
      if (url.pathname === "/api/migration/assessment/export" && req.method === "POST") {
        if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.2 })) return;
        try {
          const body = await readJsonBody(req);
          const report = await import("./services/assessment-report.js");
          const analysis = body.analysis || {};
          const meta = {
            reportId: analysis.reportId || null,
            at: analysis.assessedAt || new Date().toISOString(),
            provider: analysis.provider || null,
            cluster: analysis.cluster || cluster,
            actor: req.user?.name || analysis.actor || "operator",
            advice: body.advice || analysis.advice || [],
            suggestions: analysis.suggestions || [],
            capacity: analysis.capacity || null,
            drift: analysis.drift || null,
            ai: analysis.ai || null,
          };
          const csv = body.format === "csv";
          const stamp = (meta.reportId || "assessment").replace(/[^\w.-]/g, "-");
          res.writeHead(200, {
            "Content-Type": csv ? "text/csv; charset=utf-8" : "text/html; charset=utf-8",
            "Content-Disposition": `attachment; filename="${stamp}.${csv ? "csv" : "html"}"`,
            "Cache-Control": "no-store",
          });
          return res.end(csv ? report.toCsv(analysis, meta) : report.toHtml(analysis, meta));
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // A test migration into an isolated namespace: the answer to "can you
      // prove it boots before we commit?". This PROPOSES — it returns
      // refusals, manifests and a teardown, and a human applies them. The two
      // ways a test migration causes an outage are both about the source (a
      // cold copy powers it off; a test VM boots with its IP and MAC), so both
      // are refusals here rather than warnings in a document nobody reads.
      if (url.pathname === "/api/migration/test-migration" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const tm = await import("./services/test-migration.js");
          const namespace = body.namespace || tm.sandboxNamespace(body.wave || "wave-1");
          // Teardown deletes the whole namespace, so what is already in it
          // decides whether this may be proposed at all.
          const pre = await withClusterContext(url, async () => tm.preflight(namespace))
            .catch(() => ({ exists: false, inUse: false, reason: null }));
          const out = tm.proposeTestMigration(body.vms || [], {
            ...body, namespace,
            namespaceInUse: pre.inUse === true || pre.hasWorkloads === true,
            actor: req.user?.name || "operator",
          });
          return sendJson(res, 200, { ...out, preflight: pre });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // Target capacity on its own, for the readiness panel.
      if (url.pathname === "/api/migration/capacity" && req.method === "GET") {
        try {
          const cap = await import("./services/target-capacity.js");
          const out = await withClusterContext(url, async () => cap.readClusterCapacity());
          return sendJson(res, 200, out ?? { available: false, reason: "Selected cluster is not reachable." });
        } catch (err) { return sendJson(res, 500, { available: false, reason: err.message }); }
      }

      // Warm vs cold per VM, with reasons. The model advises; clampAdvice()
      // decides — a "warm" for a VM without change tracking is downgraded
      // before it can reach a plan.
      if (url.pathname === "/api/migration/advise" && req.method === "POST") {
        if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
        try {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await mig.adviseMigration(body.vms || [], { window: body.window || null }));
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // Group a selection the way MTV will actually accept it. Pure — no writes.
      if (url.pathname === "/api/migration/plan-preview" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          return sendJson(res, 200, mig.planGroups(body.selection || [], { ai: body.ai || null }));
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      if (url.pathname === "/api/migration/plans" && req.method === "POST") {
        if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
        try {
          const body = await readJsonBody(req);
          const { groups, errors } = mig.planGroups(body.selection || [], { ai: body.ai || null });
          if (errors.length) return sendJson(res, 200, { ok: false, errors });
          if (!groups.length) return sendJson(res, 200, { ok: false, errors: [{ message: "Nothing selected." }] });
          const out = await withClusterContext(url, async () => mig.createPlans(groups, {
            targetProvider: body.targetProvider, actor: req.user?.name || "operator", cluster,
          }));
          return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
        } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
      }

      {
        const m = url.pathname.match(/^\/api\/migration\/plans\/([\w.-]+)$/);
        if (m && req.method === "GET") {
          try {
            const out = await withClusterContext(url, async () => mig.planStatusWithEta(m[1]));
            return sendJson(res, 200, out ?? { found: false });
          } catch (err) { return sendJson(res, 400, { error: err.message }); }
        }
      }

      // Raise the change request for a plan. Writes only the ServiceNow record
      // and an annotation on the Plan — nothing migrates.
      {
        const m = url.pathname.match(/^\/api\/migration\/plans\/([\w.-]+)\/change-request$/);
        if (m && req.method === "POST") {
          if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.05 })) return;
          try {
            // The estimate is computed server-side from the plan's own
            // recorded footprint — a client-supplied figure could describe a
            // different set of machines than the one being approved. The
            // WINDOW is the operator's to choose, so that one is read from the
            // request and validated rather than computed.
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await withClusterContext(url, async () => mig.raiseMigrationCR(m[1], {
              actor: req.user?.name || "operator", cluster,
              // A window the operator chose, when they chose one. Absent means
              // use the proposal computed from this plan's own footprint.
              window: body?.window?.start && body?.window?.end ? body.window : null,
            }));
            return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
        // Where the approval stands, read from ServiceNow and written back onto
        // the Plan so a console refresh does not lose the gate.
        if (m && req.method === "GET") {
          try {
            const out = await withClusterContext(url, async () => mig.checkMigrationApproval(m[1]));
            return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
      }

      // The gate. Data moves only here, and only for an approved, Ready plan.
      {
        const m = url.pathname.match(/^\/api\/migration\/plans\/([\w.-]+)\/migrate$/);
        if (m && req.method === "POST") {
          if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.05 })) return;
          try {
            const body = await readJsonBody(req);
            const out = await withClusterContext(url, async () => mig.startMigration(m[1], {
              cutover: body.cutover || null, actor: req.user?.name || "operator", cluster,
            }));
            return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
      }

      // Migrations that have FINISHED, from the durable store rather than from
      // the cluster — a rollback deletes the Plan, so the cluster cannot answer
      // "what happened here last month".
      if (url.pathname === "/api/migration/history" && req.method === "GET") {
        try {
          const { listMigrations } = await import("./services/migration-history.js");
          const out = await listMigrations({
            limit: Number(url.searchParams.get("limit")) || 50,
            cluster: url.searchParams.get("cluster") || cluster || null,
            planName: url.searchParams.get("plan") || null,
            includeDismissed: url.searchParams.get("dismissed") === "true",
          });
          return sendJson(res, 200, out);
        } catch (err) { return sendJson(res, 400, { migrations: [], error: err.message }); }
      }

      // Hide a finished migration from the default list, or put it back. Never
      // deletes — see dismissMigration.
      {
        const m = url.pathname.match(/^\/api\/migration\/history\/([\w.-]+)\/dismiss$/);
        if (m && req.method === "POST") {
          try {
            const body = await readJsonBody(req).catch(() => ({}));
            const { dismissMigration } = await import("./services/migration-history.js");
            const out = await dismissMigration(m[1], {
              dismissed: body?.dismissed !== false,
              actor: body?.actor || "operator",
            });
            return sendJson(res, out.ok ? 200 : 404, out);
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
      }

      // Every plan on the cluster, running or finished. The console rebuilds
      // from this on open — closing the window must not lose a migration that
      // is still copying, and a cold wave runs for hours.
      if (url.pathname === "/api/migration/plans" && req.method === "GET") {
        try {
          const out = await withClusterContext(url, async () => mig.listPlans({
            includeFinished: url.searchParams.get("history") !== "false",
          }));
          return sendJson(res, 200, out ?? { available: false, plans: [], note: "Selected cluster is not reachable." });
        } catch (err) { return sendJson(res, 400, { available: false, plans: [], error: err.message }); }
      }

      // The cutover: where the plan stands, what the board approved, and what
      // may be done about it. Read-only — asked before anything goes down.
      {
        const m = url.pathname.match(/^\/api\/migration\/plans\/([\w.-]+)\/cutover$/);
        if (m && req.method === "GET") {
          try {
            const out = await withClusterContext(url, async () => mig.cutoverPosture(m[1]));
            return sendJson(res, 200, out ?? { found: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { error: err.message }); }
        }
        // The second gate. The disks moved at /migrate; the guests go down here.
        if (m && req.method === "POST") {
          if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.05 })) return;
          try {
            const body = await readJsonBody(req);
            const out = await withClusterContext(url, async () => mig.scheduleCutover(m[1], {
              at: body.at || null, actor: req.user?.name || "operator", cluster,
            }));
            return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
      }

      // Decommission — the last step, and the only irreversible one. GET asks
      // whether it may even be requested yet; POST raises the second change
      // request. Nothing here deletes anything: the agent has read-only access
      // to the source platform, and the deletion belongs to whoever owns it.
      {
        const m = url.pathname.match(/^\/api\/migration\/plans\/([\w.-]+)\/decommission$/);
        if (m && req.method === "GET") {
          try {
            const out = await withClusterContext(url, async () => mig.decommissionPosture(m[1]));
            return sendJson(res, 200, out ?? { found: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { error: err.message }); }
        }
        if (m && req.method === "POST") {
          if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.05 })) return;
          try {
            const body = await readJsonBody(req);
            const out = await withClusterContext(url, async () => mig.raiseDecommissionCR(m[1], {
              actor: req.user?.name || "operator", cluster, force: body.force === true,
            }));
            return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
      }
      // Where that second change request stands.
      {
        const m = url.pathname.match(/^\/api\/migration\/plans\/([\w.-]+)\/decommission\/approval$/);
        if (m && req.method === "GET") {
          try {
            const out = await withClusterContext(url, async () => mig.checkDecommissionApproval(m[1]));
            return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
      }

      // What rolling back would mean right now — asked before it is done.
      {
        const m = url.pathname.match(/^\/api\/migration\/plans\/([\w.-]+)\/rollback-preview$/);
        if (m && req.method === "GET") {
          try {
            const out = await withClusterContext(url, async () => {
              const st = await mig.planStatus(m[1]);
              return { planName: m[1], status: st, decision: mig.rollbackPlan(st) };
            });
            return sendJson(res, 200, out ?? { error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { error: err.message }); }
        }
      }

      {
        const m = url.pathname.match(/^\/api\/migration\/plans\/([\w.-]+)\/rollback$/);
        if (m && req.method === "POST") {
          if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.05 })) return;
          try {
            const body = await readJsonBody(req);
            const out = await withClusterContext(url, async () => mig.rollbackMigration(m[1], {
              deleteTargetVMs: body.deleteTargetVMs !== false,
              actor: req.user?.name || "operator", cluster,
            }));
            return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
      }

      {
        const m = url.pathname.match(/^\/api\/migration\/plans\/([\w.-]+)\/verify$/);
        if (m && req.method === "GET") {
          try {
            const out = await withClusterContext(url, async () => mig.verifyMigration(m[1]));
            return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
      }

      // Start migrated VMs that landed powered off. Refuses while the source is
      // still on, or unreadable — see powerOnMigrated.
      {
        const m = url.pathname.match(/^\/api\/migration\/plans\/([\w.-]+)\/power-on$/);
        if (m && req.method === "POST") {
          try {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await withClusterContext(url, async () => mig.powerOnMigrated(m[1], { names: body?.names || null }));
            return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
      }

      return sendJson(res, 404, { error: "Unknown migration endpoint" });
    }

    if (url.pathname.startsWith("/api/vm/")) {
      const vm = await import("./services/vm-provisioning.js");

      // How do I get into this VM? The question every platform makes you hunt for.
      if (url.pathname === "/api/vm/access" && req.method === "GET") {
        const ns = url.searchParams.get("namespace"), nm = url.searchParams.get("name");
        if (!ns || !nm) return sendJson(res, 400, { error: "namespace and name are required" });
        try {
          const lc = await import("./services/vm-lifecycle.js");
          const out = await withClusterContext(url, async () => lc.vmAccess(ns, nm));
          return sendJson(res, 200, out ?? { error: "Selected cluster is not reachable." });
        } catch (err) { return sendJson(res, 200, { error: err.message }); }
      }

      // ── Approval-gated provisioning ───────────────────────────────────────
      // The CAB is the authority in a change-controlled estate, so the gate can
      // live in ServiceNow rather than here. Still human-approved either way.
      if (url.pathname === "/api/vm/requests" && req.method === "GET") {
        try {
          const st = await import("./services/vm-request-store.js");
          const rows = await st.listRequests({ state: url.searchParams.get("state") || null });
          return sendJson(res, 200, {
            requests: rows.map((r) => ({
              id: r.id, state: r.state, status: st.describeState(r),
              name: r.request?.name, namespace: r.request?.namespace,
              changeRequest: r.changeRequest?.number || null,
              requestedBy: r.requestedBy, createdAt: r.createdAt, updatedAt: r.updatedAt,
              created: r.result?.created || [], error: r.error || null,
            })),
          });
        } catch (err) { return sendJson(res, 200, { requests: [], error: err.message }); }
      }
      if (url.pathname === "/api/vm/requests/submit" && req.method === "POST") {
        if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.1 })) return;
        try {
          const body = await readJsonBody(req);
          const st = await import("./services/vm-request-store.js");
          const cluster = url.searchParams.get("cluster") || body.cluster || "local";
          const out = await withClusterContext(url, async () => st.submitForApproval(body.request || {}, {
            requestedBy: body.actor || req.user?.name || "operator", cluster,
            requestId: body.requestId || null,
          }));
          return sendJson(res, 200, out ?? { ok: false, error: "Selected cluster is not reachable." });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }
      {
        const m = url.pathname.match(/^\/api\/vm\/requests\/([\w-]+)\/cancel$/);
        if (m && req.method === "POST") {
          try {
            const body = await readJsonBody(req).catch(() => ({}));
            const st = await import("./services/vm-request-store.js");
            return sendJson(res, 200, await st.cancelRequest(m[1], {
              actor: body.actor || req.user?.name || "operator", reason: body.reason,
            }));
          } catch (err) { return sendJson(res, 400, { error: err.message }); }
        }
      }
      // Manual reconcile — the timer does this on a schedule too.
      if (url.pathname === "/api/vm/requests/reconcile" && req.method === "POST") {
        if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.05 })) return;
        try {
          const st = await import("./services/vm-request-store.js");
          const out = await withClusterContext(url, async () => st.reconcileApprovals({
            cluster: url.searchParams.get("cluster") || "local",
          }));
          return sendJson(res, 200, out ?? { error: "Cluster not reachable." });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // ── Lifecycle (UC-06 phase 3) — the agent owning what it provisioned ──
      // Read-only. Produces recommendations and ready-to-raise change requests;
      // a human still approves every one.
      if (url.pathname === "/api/vm/lifecycle" && req.method === "GET") {
        try {
          const lc = await import("./services/vm-lifecycle.js");
          const out = await withClusterContext(url, async () => lc.lifecycleReport());
          return sendJson(res, 200, out ?? { error: "Selected cluster is not reachable." });
        } catch (err) { return sendJson(res, 200, { error: err.message }); }
      }
      if (url.pathname === "/api/vm/expiry" && req.method === "GET") {
        try {
          const lc = await import("./services/vm-lifecycle.js");
          const out = await withClusterContext(url, async () => lc.expirySweep());
          return sendJson(res, 200, out ?? { expired: [], error: "Cluster not reachable." });
        } catch (err) { return sendJson(res, 200, { expired: [], error: err.message }); }
      }
      if (url.pathname === "/api/vm/right-sizing" && req.method === "GET") {
        try {
          const lc = await import("./services/vm-lifecycle.js");
          const out = await withClusterContext(url, async () => lc.rightSizing());
          return sendJson(res, 200, out ?? { candidates: [], error: "Cluster not reachable." });
        } catch (err) { return sendJson(res, 200, { candidates: [], error: err.message }); }
      }
      // Raise the change request attached to a lifecycle recommendation.
      if (url.pathname === "/api/vm/lifecycle/change-request" && req.method === "POST") {
        if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.1 })) return;
        try {
          const body = await readJsonBody(req);
          if (!body?.changeRequest?.shortDescription) return sendJson(res, 400, { error: "changeRequest is required" });
          const { createChangeRequest } = await import("./utils/servicenow-client.js");
          const cr = await createChangeRequest(body.changeRequest);
          return sendJson(res, 200, { ok: true, changeRequest: cr });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      if (url.pathname === "/api/vm/templates" && req.method === "GET") {
        try {
          const out = await withClusterContext(url, async () =>
            vm.listProvisionables(url.searchParams.get("imageNamespace") || undefined));
          return sendJson(res, 200, out ?? { images: [], instanceTypes: [], notes: ["Cluster not reachable."] });
        } catch (err) { return sendJson(res, 200, { images: [], instanceTypes: [], notes: [err.message] }); }
      }

      // Free text (plus any operator corrections) -> a decision-ready card.
      if (url.pathname === "/api/vm/request" && req.method === "POST") {
        if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.5 })) return;
        try {
          const body = await readJsonBody(req);
          const out = await withClusterContext(url, async () =>
            vm.buildVMRequestCard(body.text || "", body.request || {}));
          return sendJson(res, 200, out ?? { error: "Selected cluster is not reachable." });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      if (url.pathname === "/api/vm/preflight" && req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const out = await withClusterContext(url, async () =>
            vm.preflightVMRequest(vm.normalizeVMRequest(body.request || {})));
          return sendJson(res, 200, out ?? { ok: false, blocking: [{ message: "Cluster not reachable." }] });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      if (url.pathname === "/api/vm/dry-run" && req.method === "POST") {
        if (enforceRateLimit(req, res, { burst: 8, refillPerSec: 0.3 })) return;
        try {
          const body = await readJsonBody(req);
          const cluster = url.searchParams.get("cluster") || body.cluster || "local";
          const out = await withClusterContext(url, async () =>
            vm.dryRunVMRequest(vm.normalizeVMRequest(body.request || {})));
          if (!out) return sendJson(res, 200, { ok: false, error: "Cluster not reachable." });
          // A passing dry-run is what opens the approval gate, so it is
          // recorded server-side — the gate then survives a page refresh, a
          // different browser, and a pod restart.
          if (out.ok) {
            try {
              const st = await import("./services/vm-request-store.js");
              const rec = await st.recordDryRunPassed(body.request || {}, out, {
                actor: req.user?.name || "operator", cluster,
              });
              out.requestId = rec.requestId; out.state = rec.state;
            } catch (e) { out.stateWarning = `Dry-run passed but could not be recorded: ${e.message}`; }
          }
          return sendJson(res, 200, out);
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // Rehydration: what phase is this VM's request in? Keyed by namespace and
      // name so a reloaded chat finds its own request with nothing stored in
      // the browser.
      if (url.pathname === "/api/vm/requests/active" && req.method === "GET") {
        try {
          const st = await import("./services/vm-request-store.js");
          const rec = await st.findActiveRequest({
            cluster: url.searchParams.get("cluster") || "local",
            namespace: url.searchParams.get("namespace"),
            name: url.searchParams.get("name"),
          });
          if (!rec) return sendJson(res, 200, { found: false });
          return sendJson(res, 200, {
            found: true, requestId: rec.id, state: rec.state, request: rec.request,
            changeRequest: rec.changeRequest || null, dryRun: rec.dryRun || null,
            preflight: rec.preflight || null, result: rec.result || null,
            error: rec.error || null, updatedAt: rec.updatedAt, history: rec.history || [],
          });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // Ask ServiceNow about one request, on demand. This is what moves
      // "submitted" to "approved" without depending on the background
      // reconciler being switched on.
      {
        const m = url.pathname.match(/^\/api\/vm\/requests\/([\w-]+)\/check-approval$/);
        if (m && (req.method === "POST" || req.method === "GET")) {
          try {
            const st = await import("./services/vm-request-store.js");
            return sendJson(res, 200, await st.checkApproval(m[1]));
          } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
        }
      }

      {
        const m = url.pathname.match(/^\/api\/vm\/requests\/([\w-]+)\/unlock$/);
        if (m && req.method === "POST") {
          try {
            const st = await import("./services/vm-request-store.js");
            return sendJson(res, 200, await st.unlockRequest(m[1], { actor: req.user?.name || "operator" }));
          } catch (err) { return sendJson(res, 400, { error: err.message }); }
        }
      }

      // Live state of provisioned VMs — "provisioning" is a real phase with a
      // disk import behind it, so it is reported rather than assumed complete.
      if (url.pathname === "/api/vm/status" && req.method === "GET") {
        try {
          const ns = url.searchParams.get("namespace");
          const names = (url.searchParams.get("names") || "").split(",").map((s) => s.trim()).filter(Boolean);
          if (!ns || names.length === 0) return sendJson(res, 200, { error: "namespace and names are required" });
          const out = await withClusterContext(url, async () => vm.vmRuntimeStatus(ns, names));
          return sendJson(res, 200, out ?? { error: "Cluster not reachable." });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }

      // The one human gate. Nothing reaches here without an operator clicking.
      if (url.pathname === "/api/vm/provision" && req.method === "POST") {
        if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.05 })) return;
        try {
          const body = await readJsonBody(req);
          const request = vm.normalizeVMRequest(body.request || {});
          const cluster = url.searchParams.get("cluster") || body.cluster || "local";
          const actor = body.actor || req.user?.name || "operator";

          // The gate, enforced where it counts. A greyed-out button stops a
          // mis-click; it does not stop a direct POST. When this VM has a
          // request record, provisioning is refused unless a change board
          // approved exactly what the dry-run validated.
          {
            const st = await import("./services/vm-request-store.js");
            const rec = body.requestId
              ? await st.getRequest(body.requestId)
              : await st.findActiveRequest({ cluster, namespace: request.namespace, name: request.name });
            if (rec && rec.state !== st.STATES.APPROVED) {
              return sendJson(res, 409, {
                ok: false, state: rec.state,
                error: rec.state === st.STATES.SUBMITTED
                  ? `Change request ${rec.changeRequest?.number || ""} has not been approved yet.`.trim()
                  : `This request is in "${rec.state}" — it must be approved before provisioning.`,
              });
            }
            if (rec && rec.fingerprint && rec.fingerprint !== st.fingerprintRequest(request)) {
              return sendJson(res, 409, {
                ok: false, state: rec.state,
                error: "The request changed after it was approved. Re-run the dry-run and raise a new change request.",
              });
            }
          }

          const out = await withClusterContext(url, async () => {
            const result = await vm.provisionVMRequest(request, { actor, cluster });
            if (result.ok && body.raiseChangeRequest) {
              try {
                const pre = await vm.preflightVMRequest(request);
                result.changeRequest = await vm.raiseProvisioningCR(request, pre);
              } catch (e) { result.changeRequestError = e.message; }
            }
            return result;
          });
          return sendJson(res, 200, out ?? { ok: false, error: "Cluster not reachable." });
        } catch (err) { return sendJson(res, 400, { error: err.message }); }
      }
    }

    // Promote a detection into a managed incident. Human-initiated.
    if (url.pathname === "/api/intelligence/incident-sessions/promote" && req.method === "POST") {
      if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.1 })) return;
      try {
        const body = await readJsonBody(req);
        if (!body?.detection?.signature) return sendJson(res, 400, { error: "detection (with signature) is required" });
        const { promoteDetection } = await import("./services/incident-orchestrator.js");
        const cluster = url.searchParams.get("cluster") || body.cluster || "local";
        const session = await withClusterContext(url, async () => promoteDetection(body.detection, {
          cluster, actor: body.actor || "operator", unattended: false,
        }));
        if (session === null) return sendJson(res, 200, { error: "Selected cluster is not reachable." });
        return sendJson(res, 200, { session });
      } catch (err) { return sendJson(res, 400, { error: err.message }); }
    }

    // The single human gate — plus explicit dry-run and re-plan actions so the
    // operator can preview the fix before applying it.
    const apprMatch = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/(approve|reject|dry-run|replan)$/);
    if (apprMatch && req.method === "POST") {
      if (enforceRateLimit(req, res, { burst: 12, refillPerSec: 0.3 })) return;
      try {
        const body = await readJsonBody(req).catch(() => ({}));
        const orch = await import("./services/incident-orchestrator.js");
        const actor = body.actor || "operator";
        const id = apprMatch[1];
        const session = await withClusterContext(url, async () => {
          switch (apprMatch[2]) {
            case "approve":  return orch.approveSession(id, { actor });
            case "reject":   return orch.rejectSession(id, { actor, reason: body.reason || "Rejected by operator" });
            case "dry-run":  return orch.dryRunSession(id);
            case "replan":   return orch.replanSession(id);
            default:         throw new Error("Unsupported action");
          }
        });
        if (session === null) return sendJson(res, 200, { error: "Selected cluster is not reachable." });
        return sendJson(res, 200, { session });
      } catch (err) { return sendJson(res, 400, { error: err.message }); }
    }

    // RCA document for a session. Defaults to the professional HTML report
    // (this is opened in a browser); ?format=text returns the plain-text version
    // used for ServiceNow close notes.
    // Auto-remediation policy (services/auto-remediation.js): read, propose,
    // approve (by a different person), pause (kill switch), export.
    if (url.pathname === "/api/intelligence/auto-remediation" || url.pathname.startsWith("/api/intelligence/auto-remediation/")) {
      const AR = await import("./services/auto-remediation.js");
      const who = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      const canManage = checkPermission(req, "manage");
      try {
        if (req.method === "GET" && url.pathname === "/api/intelligence/auto-remediation") {
          const st = await AR.getState();
          // The policy is fleet-wide; decisions and figures are the selected cluster's.
          const arCluster = requestedCluster(url);
          const mine = (x) => sameCluster(x.cluster, arCluster);
          let git = [];
          try { git = (await import("./services/remediation/git-providers.js")).gitStatus(); } catch { /* none */ }
          return sendJson(res, 200, {
            policy: await AR.getPolicy(arCluster), inherited: await AR.inherits(arCluster), fixTypes: AR.FIX_TYPES, trust: AR.trustStatus(await AR.getPolicy(arCluster), st.outcomes.filter(mine)),
            stats: await AR.stats({ cluster: arCluster === "all" ? null : arCluster }), versions: st.versions.filter((v) => !v.cluster || sameCluster(v.cluster, arCluster)).slice(0, 15).map(({ policy, ...v }) => v),
            proposals: st.proposals.filter((p) => !p.cluster || sameCluster(p.cluster, arCluster)).slice(0, 15), recent: st.actions.filter(mine).slice(0, 30), outcomes: st.outcomes.filter(mine).slice(0, 30), cluster: arCluster,
            gitConfigured: git.some((g) => g.configured), policyRepo: process.env.AUTO_REMEDIATION_POLICY_REPO || null, singleApprover: AR.singleApprover(),
            you: { name: who, canManage, canPause: checkPermission(req, "write") },
          });
        }
        if (req.method === "GET" && url.pathname === "/api/intelligence/auto-remediation/policy.yaml") {
          res.writeHead(200, { "Content-Type": "text/yaml; charset=utf-8", "Content-Disposition": "attachment; filename=auto-remediation.yaml" });
          return res.end(AR.toYaml(await AR.getPolicy(requestedCluster(url))));
        }
        if (req.method === "POST" && url.pathname === "/api/intelligence/auto-remediation/pause") {
          if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
          const b = await readJsonBody(req).catch(() => ({}));
          const p = await AR.pause({ by: who, reason: String(b.reason || "Paused from the console").slice(0, 200), cluster: requestedCluster(url) });
          logAuditTrailEvent({ type: "action_taken", severity: "warning", title: "Auto-remediation paused (kill switch)", details: { version: p.version }, username: who, source: "auto-remediation" }).catch(() => {});
          return sendJson(res, 200, { policy: p });
        }
        if (!canManage) return sendJson(res, 403, { error: "Admins only" });
        if (req.method === "POST" && url.pathname === "/api/intelligence/auto-remediation/propose") {
          const b = await readJsonBody(req).catch(() => ({}));
          const policy = b.yaml ? AR.fromYaml(b.yaml) : b.policy;
          // Single-approver mode applies the change at once; it is still a new, audited version.
          if (AR.singleApprover()) {
            const r = await AR.applyNow(policy, { by: who, note: b.note || "", cluster: requestedCluster(url) });
            logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Auto-remediation policy changed → v${r.version} (single approver)`, details: { note: r.note, mode: policy?.mode }, username: who, source: "auto-remediation" }).catch(() => {});
            return sendJson(res, 200, r);
          }
          const prop = await AR.propose(policy, { by: who, note: b.note || "", cluster: requestedCluster(url) });
          // Optional: the same change as a Git pull request on the policy repository.
          const repoUrl = process.env.AUTO_REMEDIATION_POLICY_REPO;
          if (repoUrl) {
            try {
              const git = await import("./services/remediation/git-providers.js");
              const repo = git.parseRepoUrl(repoUrl);
              if (repo?.configured) {
                const base0 = process.env.AUTO_REMEDIATION_POLICY_PATH || "policies/auto-remediation.yaml";
                const path = prop.cluster === "local" ? base0 : base0.replace(/(\.ya?ml)?$/, `-${prop.cluster}$1`);
                const base = await git.defaultBranch(repo);
                const cur = await git.getFile(repo, base, path);
                const pr = await git.openChange(repo, { base, branch: `policy/${prop.id}`, title: `Auto-remediation policy change (${prop.id})`, body: `${prop.note || "Policy change"}\n\nProposed by ${who} in TCS Agentic AI. Approve it in AI Intelligence → Automation → Auto-remediation (a different person must approve).`, files: [{ path, content: AR.toYaml(policy), sha: cur?.sha }], labels: ["auto-remediation-policy"] });
                prop.pr = { number: pr.number, url: pr.url };
              }
            } catch (e) { prop.prError = e.message; }
          }
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Auto-remediation policy change proposed (${prop.id})`, details: { note: prop.note }, username: who, source: "auto-remediation" }).catch(() => {});
          return sendJson(res, 200, prop);
        }
        const pm = url.pathname.match(/^\/api\/intelligence\/auto-remediation\/proposals\/(pp-[a-z0-9]+)$/);
        if (req.method === "POST" && pm) {
          const b = await readJsonBody(req).catch(() => ({}));
          const r = await AR.decide(pm[1], { by: who, approve: !!b.approve, reason: b.reason || "" });
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Auto-remediation policy ${r.status}: ${pm[1]}${r.version ? ` → v${r.version}` : ""}`, details: { by: r.by }, username: who, source: "auto-remediation" }).catch(() => {});
          return sendJson(res, 200, r);
        }
        return sendJson(res, 404, { error: "Unknown auto-remediation action" });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    // Post-incident review draft (Markdown)
    const revMd = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/review$/);
    if (revMd && req.method === "GET") {
      const { getIncidentSession, renderReviewDraft } = await import("./services/incident-orchestrator.js");
      const s = await getIncidentSession(revMd[1]);
      if (!s) return sendJson(res, 404, { error: "Not found" });
      res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `inline; filename=review-${s.incidentNumber || s.id}.md` });
      return res.end(renderReviewDraft(s));
    }
    // Work the root cause out again with AI (button on the card)
    const reAn = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/reanalyze$/);
    if (reAn && req.method === "POST") {
      if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
      if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.05 })) return;
      try {
        const { reanalyzeRCA } = await import("./services/incident-orchestrator.js");
        return sendJson(res, 200, await reanalyzeRCA(reAn[1], { by: req.user?.name || "operator" }));
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    // Was the RCA right? (feeds the RCA agent's accuracy)
    const rcaFb = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/rca-feedback$/);
    if (rcaFb && req.method === "POST") {
      if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Operators only" });
      try {
        const b = await readJsonBody(req).catch(() => ({}));
        const { recordRcaFeedback } = await import("./services/incident-orchestrator.js");
        return sendJson(res, 200, await recordRcaFeedback(rcaFb[1], { correct: !!b.correct, actualCause: b.actualCause || null, by: req.user?.name || "operator" }));
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }
    if (url.pathname === "/api/intelligence/rca-accuracy" && req.method === "GET") {
      const { rcaAccuracy } = await import("./services/incident-orchestrator.js");
      return sendJson(res, 200, await rcaAccuracy({ days: Number(url.searchParams.get("days")) || 30, cluster: requestedCluster(url) }));
    }
    const rcaMatch = url.pathname.match(/^\/api\/intelligence\/incident-sessions\/([\w-]+)\/rca$/);
    if (rcaMatch && req.method === "GET") {
      try {
        const fmt = (url.searchParams.get("format") || "html").toLowerCase();
        const { getIncidentSession, getSessionRCA } = await import("./services/incident-orchestrator.js");
        if (fmt === "text" || fmt === "txt") {
          const doc = await getSessionRCA(rcaMatch[1]);
          if (!doc) return sendJson(res, 404, { error: "Session not found" });
          res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
          return res.end(doc);
        }
        const session = await getIncidentSession(rcaMatch[1]);
        if (!session) return sendJson(res, 404, { error: "Session not found" });
        const { renderRCAHtml } = await import("./services/incident-rca-report.js");
        // ?stage=before — the RCA and proposed fix as they were before anything changed;
        // ?stage=after — the final RCA with the fix, verification and before/after state.
        const stage = url.searchParams.get("stage");
        const { beforeFixView } = await import("./services/incident-orchestrator.js");
        const fixed = !!(session.verification || session.resolvedAt);
        if (stage === "after" && !fixed) return sendJson(res, 409, { error: "The final RCA is available once the fix has been applied and verified" });
        const view = stage === "before" ? beforeFixView(session) : stage === "after" ? { ...session, _stage: "after" } : session;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(renderRCAHtml(view));
      } catch (err) { return sendJson(res, 500, { error: err.message }); }
    }

    if (url.pathname === "/api/intelligence/correlations" && req.method === "GET") {
      const force = url.searchParams.get("force") === "true";
      const result = await runCorrelation({ force });
      // AI Intelligence is one cluster's section: only matches that include it.
      const cc = requestedCluster(url);
      const correlations = (result.correlations || []).filter((c) => (c.clusters || []).some((x) => sameCluster(x, cc)))
        .map((c) => ({ ...c, otherClusters: (c.clusters || []).filter((x) => !sameCluster(x, cc)) }));
      return sendJson(res, 200, { ...result, correlations, correlationCount: correlations.length,
        criticalCount: correlations.filter((c) => c.severity === "critical").length, warningCount: correlations.filter((c) => c.severity === "warning").length, cluster: cc });
    }

    if (url.pathname === "/api/intelligence/correlations/investigate" && req.method === "POST") {
      const body = await readJsonBody(req);
      if (!body?.correlationId) return sendJson(res, 400, { error: "correlationId required" });
      const result = await investigateCorrelationById(body.correlationId);
      return sendJson(res, 200, result);
    }

    if (url.pathname === "/api/intelligence/correlations/signals" && req.method === "GET") {
      const summary = await getSignalSummary();
      return sendJson(res, 200, summary);
    }

    // -----------------------------------------------------------------------
    // Cluster info — lightweight version/node summary for the global selector
    // -----------------------------------------------------------------------
    if (req.method === "GET" && url.pathname === "/api/cluster-info") {
      const cluster = url.searchParams.get("cluster");
      if (cluster && cluster !== "local") {
        const cached = getAgentCachedResponse(cluster, "/api/cluster-info");
        if (cached) return sendJson(res, 200, cached);
      }
      try {
        const info = await withClusterContext(url, async () => {
          const [cv, nodes] = await Promise.allSettled([
            ocpGet("/apis/config.openshift.io/v1/clusterversions/version"),
            ocpGet("/api/v1/nodes"),
          ]);
          const version = cv.status === "fulfilled"
            ? (cv.value?.status?.desired?.version || cv.value?.status?.history?.[0]?.version || "unknown")
            : "unknown";
          const nodeList = nodes.status === "fulfilled" ? (nodes.value?.items || []) : [];
          const readyNodes = nodeList.filter(n =>
            (n.status?.conditions || []).some(c => c.type === "Ready" && c.status === "True"));
          return { version, nodeCount: nodeList.length, readyNodes: readyNodes.length, platform: "openshift" };
        });
        if (info === null) {
          const cached = getAgentCachedResponse(cluster, "/api/cluster-info", { skipFreshnessCheck: true });
          if (cached) return sendJson(res, 200, cached);
          return sendJson(res, 200, { version: "unknown", nodeCount: 0, readyNodes: 0, source: "agent-cache", available: false, message: "No cached data available" });
        }
        return sendJson(res, 200, info);
      } catch (err) {
        const cached = cluster ? getAgentCachedResponse(cluster, "/api/cluster-info", { skipFreshnessCheck: true }) : null;
        if (cached) return sendJson(res, 200, cached);
        return sendJson(res, err.status || 200, err.status ? { error: err.message } : { version: "unknown", nodeCount: 0, readyNodes: 0, error: err.message });
      }
    }

    // -----------------------------------------------------------------------
    // MCP Version — used by dashboard to detect image drift across clusters
    // -----------------------------------------------------------------------
    if (req.method === "GET" && url.pathname === "/api/cluster/version") {
      const agents = [];
      for (const [, agent] of _connectedAgents) {
        agents.push({
          clusterName: agent.clusterName,
          mcpVersion: agent.mcpVersion || null,
          buildHash: agent.buildHash || null,
          startedAt: agent.mcpStartedAt || null,
        });
      }
      return sendJson(res, 200, {
        hub: { mcpVersion: MCP_VERSION, buildHash: _MCP_BUILD_HASH, startedAt: _MCP_STARTED_AT },
        agents,
      });
    }

    // -----------------------------------------------------------------------
    // Hub Health Check — active probe of the local cluster's API + operators
    // -----------------------------------------------------------------------
    if (req.method === "POST" && url.pathname === "/api/cluster/health-check") {
      try {
        const checks = {};
        const cli = await detectCLI().catch(() => null);
        if (cli) {
          const nodeResult = await runExec(cli, ["get", "nodes", "-o", "json", "--request-timeout=10s"]).catch(() => null);
          if (nodeResult) {
            const parsed = JSON.parse(nodeResult);
            const nodes = parsed.items || [];
            const ready = nodes.filter(n => (n.status?.conditions || []).some(c => c.type === "Ready" && c.status === "True")).length;
            checks.nodes = { total: nodes.length, ready };
          }
          if (process.env.PLATFORM === "openshift" || process.env.IS_OPENSHIFT === "true") {
            const opResult = await runExec(cli, ["get", "clusteroperators", "-o", "json", "--request-timeout=10s"]).catch(() => null);
            if (opResult) {
              const parsed = JSON.parse(opResult);
              const ops = parsed.items || [];
              const degraded = ops.filter(o => (o.status?.conditions || []).some(c => c.type === "Degraded" && c.status === "True"));
              checks.operators = { total: ops.length, healthy: ops.length - degraded.length, degraded: degraded.length, degradedNames: degraded.map(o => o.metadata?.name) };
            }
          }
        }
        checks.apiServer = { reachable: true };
        checks.checkedAt = new Date().toISOString();
        const overall = (checks.operators?.degraded > 0) ? "degraded" : (checks.nodes && checks.nodes.ready < checks.nodes.total) ? "warning" : "healthy";
        return sendJson(res, 200, { ok: true, health: overall, checks, message: `Hub health: ${overall}` });
      } catch (err) {
        return sendJson(res, 200, { ok: false, health: "unknown", error: err.message, message: "Health check failed: " + err.message });
      }
    }

    // -----------------------------------------------------------------------
    // Hub RBAC Sync — re-apply ClusterRole for the local agent
    // -----------------------------------------------------------------------
    if (req.method === "POST" && url.pathname === "/api/cluster/rbac-sync") {
      try {
        const cli = await detectCLI().catch(() => null);
        if (!cli) return sendJson(res, 200, { ok: false, message: "CLI not available — cannot sync RBAC" });
        const ns = process.env.NAMESPACE || process.env.MCP_NAMESPACE || (process.env.PLATFORM === "openshift" ? "openshift-mcp" : "tcs-agentic-system");
        const result = await runExec(cli, ["auth", "reconcile", "-f", "-", "--remove-extra-subjects=false"], { stdin: "" }).catch(() => null);
        return sendJson(res, 200, { ok: true, message: `RBAC sync completed for ${ns}`, output: result });
      } catch (err) {
        return sendJson(res, 200, { ok: false, error: err.message, message: "RBAC sync failed: " + err.message });
      }
    }

    // -----------------------------------------------------------------------
    // Redeploy — trigger rollout restart on local or remote cluster
    // -----------------------------------------------------------------------
    if (req.method === "POST" && url.pathname === "/api/cluster/redeploy") {
      // Rollout restart through the Kubernetes API — stamping the pod-template
      // annotation is exactly what `kubectl rollout restart` does. The previous
      // implementation shelled out to oc/kubectl, which are not in the runtime
      // image, so this endpoint could only ever fail in-cluster ("Neither oc
      // nor kubectl found") — including when the hub proxied it to a spoke.
      const ns = process.env.NAMESPACE || process.env.MCP_NAMESPACE || (process.env.PLATFORM === "openshift" ? "openshift-mcp" : "tcs-agentic-system");
      const primary = process.env.DEPLOYMENT_NAME || (MCP_MODE === "spoke" ? "agentic-ai-agent" : "agentic-ai-control-plane");
      const tcsNs = process.env.PLATFORM === "openshift" ? "openshift-tcs-agentic" : "tcs-agentic-system";

      // Candidate deployments, by naming convention across installation paths.
      // One that does not exist is skipped, not treated as a failure.
      const targets = [];
      const add = (n, d) => { if (n && d && !targets.some((t) => t.ns === n && t.name === d)) targets.push({ ns: n, name: d }); };
      add(ns, primary);
      add(ns, "agentic-ai-agent");
      add(ns, "agentic-ai-server");
      add(ns, "mcp-dashboard");
      add(tcsNs, "tcs-agentic-ai");

      // Without an API server address every patch fails with an opaque URL
      // parse error. Say what is actually wrong instead.
      if (!process.env.OPENSHIFT_API_URL && !process.env.KUBERNETES_SERVICE_HOST) {
        return sendJson(res, 500, {
          ok: false,
          error: "No Kubernetes API endpoint available — this process is not running in a cluster and OPENSHIFT_API_URL is unset.",
          message: "Redeploy failed",
        });
      }

      const restartedAt = new Date().toISOString();
      const patch = { spec: { template: { metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": restartedAt } } } } };
      const restarted = [], skipped = [], failed = [];
      for (const t of targets) {
        try {
          await ocpPatch(`/apis/apps/v1/namespaces/${t.ns}/deployments/${t.name}`, patch);
          restarted.push(`${t.ns}/${t.name}`);
        } catch (e) {
          const msg = e.message || String(e);
          if (/404|NotFound/i.test(msg)) skipped.push(`${t.ns}/${t.name}`);
          else failed.push({ target: `${t.ns}/${t.name}`, error: msg.slice(0, 200) });
        }
      }

      if (restarted.length === 0) {
        const forbidden = failed.some((f) => /\b403\b|forbidden/i.test(f.error));
        return sendJson(res, 500, {
          ok: false,
          error: forbidden
            ? `RBAC: this service account cannot patch deployments in ${ns}. Grant it "patch" on apps/deployments.`
            : (failed[0]?.error || `No known agent deployment found in ${ns} — set DEPLOYMENT_NAME to the right name.`),
          message: "Redeploy failed", restarted, skipped, failed,
        });
      }
      return sendJson(res, 200, {
        ok: true, restartedAt, restarted, skipped,
        ...(failed.length ? { failed } : {}),
        message: `Rollout restart triggered for ${restarted.join(", ")}`,
      });
    }

    // -----------------------------------------------------------------------
    // Cluster Registration — add K8s clusters via dashboard (direct API)
    // -----------------------------------------------------------------------
    if (url.pathname === "/api/hub/clusters" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { name, platform } = body;
      let { apiUrl, token } = body;
      if (!name) return sendJson(res, 400, { error: "Cluster name is required" });

      // Check for existing entry to merge (avoid duplicates on re-register)
      const existingKey = findClusterKey(name, apiUrl);
      if (existingKey && existingKey !== name) {
        _connectedAgents.delete(existingKey);
        console.error(`[hub] Removing duplicate entry "${existingKey}" — merging into "${name}"`);
      }

      // Detect kubeconfig YAML pasted as token and extract server + token
      let kubeconfigDetected = false;
      let rawKubeconfig = null;
      if (token) {
        const kc = extractFromKubeconfig(token);
        if (kc) {
          kubeconfigDetected = true;
          rawKubeconfig = token;
          if (kc.server && !apiUrl) apiUrl = kc.server;
          if (kc.token) token = kc.token;
          else token = null;
          console.error(`[hub] Kubeconfig detected — extracted server: ${kc.server || "none"}, token: ${kc.token ? "yes" : "no"}, clientCert: ${kc.hasClientCert ? "yes" : "no"}`);
        }
      }

      const spokeMode = body.spokeMode || false;
      if (!apiUrl && !spokeMode) return sendJson(res, 400, { error: "API server URL is required" });
      if (apiUrl && isBlockedUrl(apiUrl)) return sendJson(res, 400, { error: "API URL targets a blocked address range" });

      // For credential storage: prefer extracted bearer token, fall back to raw kubeconfig
      const credToken = token || rawKubeconfig || null;

      let testResult = null;
      if (apiUrl && !spokeMode) {
        try {
          const headers = { Accept: "application/json" };
          if (token) headers.Authorization = `Bearer ${token}`;
          const testResp = await clusterFetch(`${apiUrl}/api/v1/namespaces?limit=1`, {
            headers,
            signal: AbortSignal.timeout(10000),
          });
          if (testResp.ok) {
            const data = await testResp.json();
            testResult = { ok: true, namespaces: (data.items || []).length };
          } else {
            const errText = await testResp.text().catch(() => "");
            testResult = { ok: false, status: testResp.status, message: errText.slice(0, 200) };
          }
        } catch (err) {
          testResult = { ok: false, message: err.message };
        }
      } else if (spokeMode) {
        testResult = { ok: true, mode: "spoke", message: "Spoke mode — agent will connect to hub" };
      }

      _connectedAgents.set(name, {
        clusterName: name,
        platform: platform || "k8s",
        apiUrl,
        token: credToken,
        kubeconfig: rawKubeconfig || null,
        registeredAt: new Date().toISOString(),
        lastReport: null,
        lastReportTime: null,
        status: testResult?.ok ? "live" : "registered",
        connectionTest: testResult,
        source: "dashboard",
      });

      saveClustersToDB().catch(() => {});
      if (credToken && apiUrl) {
        clusterCredsUpsert(name, apiUrl, credToken, platform || "openshift", name).catch(err =>
          console.warn(`[hub] Failed to save cluster credentials: ${err.message}`));
      }
      console.error(`[hub] Cluster registered: ${name} (${platform}) — test: ${testResult?.ok ? "OK" : "skipped/failed"}${kubeconfigDetected ? " (kubeconfig parsed)" : ""}`);
      return sendJson(res, 200, {
        ok: true,
        cluster: { name, platform, status: testResult?.ok ? "live" : "registered" },
        connectionTest: testResult,
        kubeconfigDetected,
      });
    }

    if (url.pathname === "/api/hub/clusters" && req.method === "GET") {
      // Heartbeat protocol v1 thresholds (seconds)
      const HB_STALE_THRESHOLD = 90;
      const HB_UNREACHABLE_THRESHOLD = 300;

      const clusters = [];
      for (const [, agent] of _connectedAgents) {
        // Determine real status from multiple signals (report + heartbeat + bridge)
        const agentReportElapsed = agent.lastReportTime
          ? (Date.now() - new Date(agent.lastReportTime).getTime()) / 1000
          : null;
        const heartbeatElapsed = agent.lastHeartbeat
          ? (Date.now() - new Date(agent.lastHeartbeat).getTime()) / 1000
          : null;

        let status;
        const hasBridge = hasActiveChannel(agent.clusterName);
        const hasReport = agentReportElapsed !== null;
        const hasHeartbeat = heartbeatElapsed !== null;
        const reportFresh = hasReport && agentReportElapsed < 300;
        const reportStale = hasReport && agentReportElapsed >= 300 && agentReportElapsed < 900;
        const heartbeatFresh = hasHeartbeat && heartbeatElapsed < HB_STALE_THRESHOLD;
        const heartbeatStale = hasHeartbeat && heartbeatElapsed >= HB_STALE_THRESHOLD && heartbeatElapsed < HB_UNREACHABLE_THRESHOLD;
        const heartbeatDead = hasHeartbeat && heartbeatElapsed >= HB_UNREACHABLE_THRESHOLD;

        if ((reportFresh || heartbeatFresh) && hasBridge) {
          status = "active";
        } else if (reportFresh && !hasBridge) {
          status = "reporting";
        } else if (hasBridge && !hasReport && heartbeatFresh) {
          status = "connected";
        } else if (hasBridge && !hasReport) {
          status = "connected";
        } else if (heartbeatDead && !reportFresh) {
          status = "unreachable";
        } else if (heartbeatStale || reportStale) {
          status = "stale";
        } else if (agent.lastHealthResult) {
          if (agent.lastHealthResult.reachable && !agent.lastHealthResult.authError) {
            status = "active";
          } else if (agent.lastHealthResult.reachable && agent.lastHealthResult.authError) {
            status = "auth-error";
          } else {
            status = "unreachable";
          }
        } else if (agent.connectionTest) {
          status = agent.connectionTest.ok ? "waiting" : "error";
        } else if (agent.source === "dashboard" && !hasReport) {
          status = "pending";
        } else if (agent.source === "agent" && !hasReport) {
          status = "waiting";
        } else {
          status = "waiting";
        }

        clusters.push({
          name: agent.clusterName,
          platform: agent.platform,
          apiUrl: agent.apiUrl,
          hasToken: !!agent.token,
          agentVersion: agent.agentVersion || null,
          agentType: agent.agentType || null,
          actionsEnabled: agent.actionsEnabled === true,
          status,
          bridgeConnected: hasActiveChannel(agent.clusterName),
          registeredAt: agent.registeredAt,
          lastReportTime: agent.lastReportTime,
          lastHeartbeat: agent.lastHeartbeat || null,
          heartbeatSeq: agent.heartbeatSeq || 0,
          agentUptime: agent.agentUptime || null,
          agentMemMB: agent.agentMemMB || null,
          agentHealthy: agent.agentHealthy !== false,
          lastHealthCheck: agent.lastHealthCheck || null,
          lastHealthResult: agent.lastHealthResult || null,
          source: agent.source || "agent",
          summary: agent.lastReport ? (() => {
            const _r = agent.lastReport;
            const _d = _r.clusterOperators?.degraded || 0;
            const _t = _r.nodes?.total || 0;
            const _rd = _r.nodes?.ready || 0;
            const _h = _d > 0 ? "degraded" : (_rd < _t ? "warning" : "healthy");
            return {
              version: _r.openshiftVersion || _r.kubernetesVersion || "",
              health: _h,
              nodes: `${_rd}/${_t}`,
              pods: _r.pods?.total || 0,
              issues: _r.pods?.issues?.length || 0,
              warnings: _r.events?.warnings || 0,
            };
          })() : null,
        });
      }
      return sendJson(res, 200, { clusters });
    }

    // On-demand cluster health check
    if (url.pathname.match(/^\/api\/hub\/clusters\/[^/]+\/health$/) && req.method === "GET") {
      const name = decodeURIComponent(url.pathname.split("/api/hub/clusters/")[1].replace("/health", ""));
      const resolvedKey = findClusterKey(name) || name;
      const agent = _connectedAgents.get(resolvedKey);
      if (!agent) return sendJson(res, 404, { error: "Cluster not found" });

      // If agent reported recently, trust it — don't override with a token-based probe
      const agentReportAge = agent.lastReportTime
        ? (Date.now() - new Date(agent.lastReportTime).getTime()) / 1000
        : null;
      if (agentReportAge !== null && agentReportAge < 300) {
        agent.status = "live";
        agent.lastHealthCheck = new Date().toISOString();
        agent.lastHealthResult = { reachable: true, agentReported: true, agentReportAge: Math.round(agentReportAge) };
        _connectedAgents.set(resolvedKey, agent);
        saveClustersToDB().catch(() => {});
        return sendJson(res, 200, { name: resolvedKey, status: "live", healthCheck: agent.lastHealthResult, checkedAt: agent.lastHealthCheck });
      }

      const result = await probeClusterHealth(agent);
      agent.lastHealthCheck = new Date().toISOString();
      agent.lastHealthResult = result;
      if (result.reachable && !result.authError) {
        agent.status = "live";
      } else if (result.reachable && result.authError) {
        agent.status = "auth-error";
        result.hint = "The stored bearer token has expired. Use a long-lived service account token, or re-register with a fresh token.";
      } else {
        agent.status = "unreachable";
      }
      _connectedAgents.set(resolvedKey, agent);
      saveClustersToDB().catch(() => {});
      return sendJson(res, 200, { name: resolvedKey, status: agent.status, healthCheck: result, checkedAt: agent.lastHealthCheck });
    }

    if (url.pathname.startsWith("/api/hub/clusters/") && req.method === "DELETE") {
      const name = decodeURIComponent(url.pathname.split("/api/hub/clusters/")[1]);
      const resolvedKey = findClusterKey(name) || name;
      _connectedAgents.delete(resolvedKey);
      saveClustersToDB().catch(() => {});
      if (CLUSTER_STORE_ENABLED) deleteClusterSnapshot(resolvedKey).catch(() => {});
      return sendJson(res, 200, { ok: true, deleted: resolvedKey });
    }

    // -----------------------------------------------------------------------
    // AI Hub Performance / Monitoring (Pillar 6)
    // -----------------------------------------------------------------------
    if (url.pathname === "/api/hub/performance" && req.method === "GET") {
      const hours = Math.min(168, Math.max(1, parseInt(url.searchParams.get("hours") || "24", 10)));
      const [summary, series, intents, providers, errors, recent] = await Promise.all([
        getMetricsSummary(hours).catch(() => null),
        getTimeSeries(hours).catch(() => []),
        getTopIntents(hours, 8).catch(() => []),
        getProviderBreakdown(hours).catch(() => []),
        getErrorBreakdown(hours).catch(() => []),
        getRecentEvents(15).catch(() => []),
      ]);
      return sendJson(res, 200, {
        windowHours: hours,
        summary,
        timeSeries: series,
        topIntents: intents,
        providers,
        errors,
        recentEvents: recent,
      });
    }

    // -----------------------------------------------------------------------
    // Cluster Credentials — direct-access pattern (industry-standard Rancher/ArgoCD style)
    // Control plane stores cluster API URLs + SA tokens and calls OCP APIs directly.
    // -----------------------------------------------------------------------
    if (url.pathname === "/api/clusters/register" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { clusterName, apiUrl, token, platform, displayName } = body || {};
      if (!clusterName || !apiUrl || !token) return sendJson(res, 400, { error: "clusterName, apiUrl, and token are required" });
      try {
        const row = await clusterCredsUpsert(clusterName, apiUrl, token, platform || "openshift", displayName || "");
        if (!row) return sendJson(res, 503, { error: "Database unavailable" });
        console.log(`[cluster-creds] Registered: ${clusterName} → ${apiUrl}`);
        return sendJson(res, 200, { ok: true, cluster: { clusterName, apiUrl, platform: platform || "openshift", displayName: displayName || clusterName } });
      } catch (err) {
        console.error(`[cluster-creds] Register error: ${err.message}`);
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (url.pathname === "/api/clusters/list" && req.method === "GET") {
      try {
        const clusters = await clusterCredsList();
        return sendJson(res, 200, { clusters });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (url.pathname === "/api/clusters/test" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { clusterName, apiUrl, token } = body || {};
      if (!apiUrl || !token) return sendJson(res, 400, { error: "apiUrl and token required" });
      try {
        const { withRemoteCluster } = await import("./utils/openshift-client.js");
        const cv = await withRemoteCluster(apiUrl.replace(/\/+$/, ""), token, () =>
          import("./utils/openshift-client.js").then(m => m.ocpGet("/apis/config.openshift.io/v1/clusterversions/version"))
        );
        const ver = cv?.status?.desired?.version || "unknown";
        return sendJson(res, 200, { ok: true, version: ver, message: `Connected to ${clusterName || "cluster"} (OCP ${ver})` });
      } catch (err) {
        return sendJson(res, 200, { ok: false, error: err.message, message: `Connection failed: ${err.message}` });
      }
    }

    if (url.pathname.match(/^\/api\/clusters\/[^/]+$/) && req.method === "DELETE") {
      const name = decodeURIComponent(url.pathname.split("/").pop());
      const removed = await clusterCredsRemove(name);
      return sendJson(res, 200, { ok: removed, message: removed ? `Cluster "${name}" removed` : `Cluster "${name}" not found` });
    }

    // -----------------------------------------------------------------------
    // Spoke API — Hub/Spoke federation (same MCP server image on every cluster)
    // Spokes register their URL; hub proxies API calls to them for identical results.
    // -----------------------------------------------------------------------
    if (url.pathname === "/api/spoke/register" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { clusterName, spokeUrl, platform, version } = body;
      if (!clusterName || !spokeUrl) return sendJson(res, 400, { error: "clusterName and spokeUrl required" });
      // A cluster's own credential registers that cluster only.
      const bindErr = SEC.noteAgentCredential(req.user, clusterName);
      if (bindErr) return sendJson(res, 403, { error: bindErr });
      const secPolicy = SEC.onAgentReport(clusterName, body.security);
      const entry = registerSpoke(clusterName, spokeUrl, { platform, version });
      // "hub-cluster" is the management cluster's own MCP server (the ACM
      // local-cluster pattern) — it must NOT appear as a separate cluster
      // card (the picker already shows the hub).
      if (clusterName === HUB_AGENT_CLUSTER || clusterName.toLowerCase() === HUB_AGENT_CLUSTER.toLowerCase()) {
        console.log(`[spoke] Local MCP server registered: ${spokeUrl} — this cluster's data plane now served by the spoke pipeline`);
        saveHubAgentSpoke({ spokeUrl, platform }).catch(() => {});
        const localLlmCfg = agentLLMConfig(await getActiveLLMConfig().catch(() => null));
        const regHubProto = req.headers["x-forwarded-proto"] || "https";
        const regHubHost = req.headers.host || "";
        if (localLlmCfg && regHubHost) localLlmCfg.relayUrl = `${regHubProto}://${regHubHost}/api/llm/relay`;
        return sendJson(res, 200, { ok: true, message: `Local MCP server "${clusterName}" registered`, hubVersion: "1.2.0", llmConfig: localLlmCfg, security: secPolicy });
      }
      // Also register in _connectedAgents so the cluster picker sees it
      const existingKey = findClusterKey(clusterName);
      const existing = existingKey ? _connectedAgents.get(existingKey) : null;
      const now = new Date().toISOString();
      _connectedAgents.set(existingKey || clusterName, {
        ...(existing || {}),
        clusterName: existingKey || clusterName,
        platform: platform || "k8s",
        agentVersion: version || "1.2.0",
        agentType: "spoke-mcp",
        capabilities: ["full-mcp", "scan", "events", "metrics", "ai-reasoning", "actions"],
        actionsEnabled: true,
        registeredAt: entry.registeredAt,
        status: "live",
        source: "spoke",
        spokeUrl: entry.spokeUrl,
        lastHeartbeat: now,
        lastReportTime: now,
      });
      saveClustersToDB().catch(() => {});

      // Fetch summary from spoke so dashboard shows version/nodes/pods immediately
      fetchSpokeSummary(existingKey || clusterName, entry.spokeUrl).catch(() => {});

      const regLlmCfg = agentLLMConfig(await getActiveLLMConfig().catch(() => null));
      const regProto = req.headers["x-forwarded-proto"] || "https";
      const regHost = req.headers.host || "";
      if (regLlmCfg && regHost) regLlmCfg.relayUrl = `${regProto}://${regHost}/api/llm/relay`;
      const _regDbReady = await dbEnabled();
      return sendJson(res, 200, { ok: true, message: `Spoke "${clusterName}" registered`, hubVersion: "1.2.0", llmConfig: regLlmCfg, dbRelay: _regDbReady, security: secPolicy });
    }

    if (url.pathname === "/api/spoke/heartbeat" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { clusterName, spokeUrl: hbSpokeUrl, platform: hbPlatform, ts, uptime, memMB, healthy, mcpVersion, buildHash, startedAt: spokeStartedAt } = body;
      if (!clusterName) return sendJson(res, 400, { error: "clusterName required" });
      const hbBindErr = SEC.noteAgentCredential(req.user, clusterName);
      if (hbBindErr) return sendJson(res, 403, { error: hbBindErr });
      const hbSecPolicy = SEC.onAgentReport(clusterName, body.security);
      // Self-healing: re-register the spoke if the registry was lost (e.g.
      // control-plane restart) — the heartbeat carries everything needed.
      if (hbSpokeUrl && !hasSpoke(clusterName)) {
        registerSpoke(clusterName, hbSpokeUrl, { platform: hbPlatform });
        console.log(`[spoke] Re-registered from heartbeat: ${clusterName} (${hbSpokeUrl})`);
        if (clusterName === HUB_AGENT_CLUSTER || clusterName.toLowerCase() === HUB_AGENT_CLUSTER.toLowerCase()) {
          saveHubAgentSpoke({ spokeUrl: hbSpokeUrl, platform: hbPlatform }).catch(() => {});
        }
      }
      updateSpokeHeartbeat(clusterName, { healthy, uptime, memMB });
      const key = findClusterKey(clusterName) || clusterName;
      const isHub = clusterName === HUB_AGENT_CLUSTER || clusterName.toLowerCase() === HUB_AGENT_CLUSTER.toLowerCase();
      let agent = _connectedAgents.get(key);
      if (!agent && !isHub) {
        const now = new Date().toISOString();
        agent = {
          clusterName: key,
          platform: hbPlatform || "k8s",
          agentType: "spoke-mcp",
          capabilities: ["full-mcp", "scan", "events", "metrics", "ai-reasoning", "actions"],
          actionsEnabled: true,
          registeredAt: now,
          status: "live",
          source: "spoke",
          spokeUrl: hbSpokeUrl,
          lastHeartbeat: now,
          lastReportTime: now,
        };
        _connectedAgents.set(key, agent);
        saveClustersToDB().catch(() => {});
        fetchSpokeSummary(key, hbSpokeUrl).catch(() => {});
        console.log(`[spoke] Restored _connectedAgents entry from heartbeat: ${key}`);
      }
      if (agent) {
        const now = new Date().toISOString();
        agent.lastHeartbeat = now;
        agent.lastReportTime = now;
        agent.agentHealthy = healthy !== false;
        agent.status = "live";
        if (mcpVersion) agent.mcpVersion = mcpVersion;
        if (buildHash) agent.buildHash = buildHash;
        if (spokeStartedAt) agent.mcpStartedAt = spokeStartedAt;
        _connectedAgents.set(key, agent);
      }
      const hbLlmCfg = agentLLMConfig(await getActiveLLMConfig().catch(() => null));
      const hubProto = req.headers["x-forwarded-proto"] || "https";
      const hubHost = req.headers.host || "";
      if (hbLlmCfg && hubHost) {
        hbLlmCfg.relayUrl = `${hubProto}://${hubHost}/api/llm/relay`;
      }
      const _hbDbReady = await dbEnabled();
      return sendJson(res, 200, { ok: true, hubVersion: MCP_VERSION, llmConfig: hbLlmCfg, dbRelay: _hbDbReady, security: hbSecPolicy });
    }

    // LLM relay — spoke pods route LLM calls through the hub so they don't
    // need direct network egress to Azure/OpenAI.
    if (url.pathname === "/api/llm/relay" && req.method === "POST") {
      const body = await readJsonBody(req);
      console.log(`[llm-relay] Request received: provider=${body?.provider || "?"}, messages=${body?.messages?.length ?? 0}`);
      if (!body || !body.messages) return sendJson(res, 400, { error: "messages required" });
      try {
        // The model endpoint and key always come from the hub's own settings.
        // Whatever an agent sends for them is ignored (older agents still send
        // the values the hub gave them; anything else is recorded).
        const relayOpts = { provider: body.provider, model: body.model, azureDeployment: body.azureDeployment, azureApiVersion: body.azureApiVersion };
        const { resolveLLMOpts } = await import("./services/dashboard-api.js");
        await resolveLLMOpts(relayOpts);
        if (body.apiUrl && relayOpts.apiUrl && String(body.apiUrl).replace(/\/+$/, "") !== String(relayOpts.apiUrl).replace(/\/+$/, "")) {
          SEC.recordEvent({ type: "ignored", title: "Ignored · model address sent to the relay", detail: `${req.user?.cluster || req.user?.name || "caller"} asked for another endpoint; the hub's own setting was used`, cluster: req.user?.cluster || null, path: url.pathname });
        }
        const result = await callLLM({
          messages: body.messages,
          provider: relayOpts.provider,
          apiUrl: relayOpts.apiUrl,
          apiKey: relayOpts.apiKey,
          model: relayOpts.model,
          maxTokens: body.maxTokens || 2000,
          temperature: body.temperature ?? 0.3,
          system: body.system || null,
          tools: body.tools || null,
          azureDeployment: relayOpts.azureDeployment,
          azureApiVersion: relayOpts.azureApiVersion,
          // Private AI from an agent: the hub routes it (its models, its records).
          ...(Array.isArray(body.images) && body.images.length ? { images: body.images } : {}),
          ...(body.conversationId ? { conversationId: body.conversationId } : {}),
          ...(body.metadata && typeof body.metadata === "object" ? { metadata: body.metadata } : {}),
          ...(typeof body.userId === "string" ? { userId: body.userId.slice(0, 120) } : {}),
          // Hard questions from an agent: the hub applies its deep model (CHAT_DEEP_*).
          ...(body.tier === "deep" ? { tier: "deep" } : {}),
        });
        return sendJson(res, 200, result);
      } catch (err) {
        console.error(`[llm-relay] Error: ${err.message}`);
        return sendJson(res, 502, { error: err.message });
      }
    }

    // DB relay — spokes route all DB queries through hub (no credentials leave hub).
    // Only hub (MCP_MODE !== spoke) serves this; prevents relay loops.
    if (url.pathname === "/api/db/query" && req.method === "POST") {
      if (MCP_MODE === "spoke") return sendJson(res, 403, { error: "relay not available on spoke" });
      const body = await readJsonBody(req);
      if (!body || !body.text) return sendJson(res, 400, { error: "text required" });
      {
        // Agents may use the relay for their records, never for the hub's
        // security records (credential key, codes, settings). Reads of other
        // sensitive tables are recorded, not refused, so no agent feature breaks.
        const qText = String(body.text);
        const qParams = Array.isArray(body.params) ? body.params : [];
        const who = req.user?.cluster || req.user?.name || "unknown";
        if (qParams.some((x) => typeof x === "string" && x.startsWith("security.")) || /['"]security\.[a-z-]+['"]/i.test(qText)) {
          SEC.recordEvent({ type: "blocked", severity: "critical", title: "Blocked · database relay asked for security records", detail: `Caller ${who}`, cluster: req.user?.cluster || null, path: url.pathname, client: SEC.clientOf(req) });
          return sendJson(res, 403, { error: "Security records are not available through the database relay" });
        }
        const sensitive = /\b(cluster_credentials|users)\b/i.test(qText) ? (qText.match(/\b(cluster_credentials|users)\b/i)[1]) : qParams.includes("llm_settings") ? "llm_settings" : null;
        if (sensitive) SEC.recordEvent({ type: "logged", severity: "info", title: `Logged · agent read a sensitive table`, detail: `${who} · ${sensitive} via database relay · allowed`, cluster: req.user?.cluster || null, path: url.pathname });
      }
      try {
        const result = await dbQuery(body.text, body.params || []);
        if (!result) return sendJson(res, 503, { error: "database unavailable" });
        return sendJson(res, 200, { rows: result.rows, rowCount: result.rowCount });
      } catch (err) {
        console.error(`[db-relay] Query error: ${err.message}`);
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (url.pathname === "/api/spoke/status" && req.method === "GET") {
      return sendJson(res, 200, { spokes: getSpokeStatus() });
    }

    // The hub token is no longer handed out: each cluster gets its own
    // credential (POST /api/security/install, or Settings → Security).
    if (url.pathname === "/api/spoke/join-token" && req.method === "GET") {
      return sendJson(res, 200, { token: "", perCluster: true, message: "The hub token is no longer handed out. Connect New Cluster creates a credential for that cluster only." });
    }

    if (url.pathname === "/api/spoke/join-config" && req.method === "GET") {
      const platform = url.searchParams.get("platform") || "openshift";
      const clusterName = url.searchParams.get("clusterName") || "<cluster-name>";
      const hubHost = req.headers.host || "hub.example.com";
      const hubProto = req.headers["x-forwarded-proto"] || "https";
      const hubUrl = `${hubProto}://${hubHost}`;
      // A credential for this cluster only, fetched on the cluster with a one-time code.
      let hubToken = "";
      let hubTokenArg = "<cluster-credential>";
      if (clusterName !== "<cluster-name>") {
        try {
          hubToken = SEC.issueCredential(clusterName, req.user?.name || null);
          const oneTime = SEC.createCode({ kind: "credential", cluster: clusterName, by: req.user?.name || null });
          hubTokenArg = `"$(curl -fsSL '${hubUrl}/api/security/credential/${encodeURIComponent(clusterName)}?code=${oneTime.code}')"`;
        } catch { /* no key store yet: leave the placeholder */ }
      }
      const image = process.env.MCP_IMAGE || "quay.io/karuppucs/openshift-mcp-server:latest";
      const spokeNs = platform === "openshift" ? "openshift-mcp" : "tcs-agentic-system";

      const command = [
        "./deploy/mcp/deploy.sh",
        `--hub-url ${hubUrl}`,
        `--hub-token ${hubTokenArg}`,
        `--cluster-name ${clusterName}`,
        `--platform ${platform}`,
        ...(platform === "openshift" ? ["--tls-skip"] : []),
      ].join(" \\\n  ");

      const yaml = `# TCS Agentic AI — MCP server deployment for ${clusterName} (${platform})
# Apply on the target cluster: kubectl apply -f mcp-server-join.yaml
---
apiVersion: v1
kind: Namespace
metadata:
  name: ${spokeNs}
  labels:
    app.kubernetes.io/name: agentic-ai-agent
    app.kubernetes.io/part-of: tcs-agentic-ai
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: agentic-ai-agent
  namespace: ${spokeNs}
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: agentic-ai-agent-reader
rules:
  - apiGroups: [""]
    resources: [nodes, pods, pods/log, services, namespaces, events, resourcequotas,
                limitranges, configmaps, secrets, serviceaccounts, persistentvolumeclaims,
                persistentvolumes, endpoints, replicationcontrollers]
    verbs: [get, list, watch]
  - apiGroups: [apps]
    resources: [deployments, statefulsets, daemonsets, replicasets]
    verbs: [get, list, watch]
  - apiGroups: [batch]
    resources: [jobs, cronjobs]
    verbs: [get, list, watch]
  - apiGroups: [networking.k8s.io]
    resources: [networkpolicies, ingresses]
    verbs: [get, list, watch]
  - apiGroups: [rbac.authorization.k8s.io]
    resources: [roles, rolebindings, clusterroles, clusterrolebindings]
    verbs: [get, list, watch]
  - apiGroups: [storage.k8s.io]
    resources: [storageclasses, volumeattachments]
    verbs: [get, list, watch]
  - apiGroups: [autoscaling]
    resources: [horizontalpodautoscalers]
    verbs: [get, list, watch]
  - apiGroups: [policy]
    resources: [poddisruptionbudgets, podsecuritypolicies]
    verbs: [get, list, watch]
  - apiGroups: [metrics.k8s.io]
    resources: [nodes, pods]
    verbs: [get, list]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: agentic-ai-agent-reader-binding
subjects:
  - kind: ServiceAccount
    name: agentic-ai-agent
    namespace: ${spokeNs}
roleRef:
  kind: ClusterRole
  name: agentic-ai-agent-reader
  apiGroup: rbac.authorization.k8s.io
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: agentic-ai-agent-config
  namespace: ${spokeNs}
data:
  MCP_MODE: "spoke"
  MCP_TRANSPORT: "sse"
  MCP_SERVER_PORT: "3000"
  LOG_LEVEL: "info"
  HUB_URL: "${hubUrl}"
  CLUSTER_NAME: "${clusterName}"
  CLUSTER_PLATFORM: "${platform}"
  HUB_TLS_SKIP_VERIFY: "${platform === "openshift" ? "true" : "false"}"
  AUTH_MODE: "none"
  EMERGENCY_AUTO_FIX: "false"
  ALLOW_PRIVATE_CLUSTER_IPS: "true"
  DEPLOYMENT_NAME: "agentic-ai-agent"
  MCP_NAMESPACE: "${spokeNs}"
---
apiVersion: v1
kind: Secret
metadata:
  name: agentic-ai-agent-secrets
  namespace: ${spokeNs}
type: Opaque
stringData:
  MCP_API_TOKEN: ""
  HUB_API_TOKEN: "${hubToken}"
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: agentic-ai-agent
  namespace: ${spokeNs}
  labels:
    app.kubernetes.io/name: agentic-ai-agent
    app.kubernetes.io/part-of: tcs-agentic-ai
spec:
  replicas: 1
  selector:
    matchLabels:
      app.kubernetes.io/name: agentic-ai-agent
  template:
    metadata:
      labels:
        app.kubernetes.io/name: agentic-ai-agent
    spec:
      serviceAccountName: agentic-ai-agent
      containers:
        - name: agentic-ai-agent
          image: ${image}
          ports:
            - containerPort: 3000
          envFrom:
            - configMapRef:
                name: agentic-ai-agent-config
            - secretRef:
                name: agentic-ai-agent-secrets
          env:
            - name: NODE_EXTRA_CA_CERTS
              value: "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"
            - name: NODE_OPTIONS
              value: "--max-old-space-size=768"
          resources:
            requests:
              memory: "512Mi"
              cpu: "250m"
            limits:
              memory: "1Gi"
              cpu: "1"
          readinessProbe:
            httpGet:
              path: /readyz
              port: 3000
            initialDelaySeconds: 10
            periodSeconds: 15
          livenessProbe:
            httpGet:
              path: /healthz
              port: 3000
            initialDelaySeconds: 15
            periodSeconds: 30
---
apiVersion: v1
kind: Service
metadata:
  name: agentic-ai-agent
  namespace: ${spokeNs}
spec:
  selector:
    app.kubernetes.io/name: agentic-ai-agent
  ports:
    - port: 3000
      targetPort: 3000
      name: http`;

      return sendJson(res, 200, {
        hubUrl,
        hubTokenSet: !!hubToken,
        platform,
        clusterName,
        namespace: spokeNs,
        image,
        command,
        yaml,
      });
    }

    if (url.pathname.match(/^\/api\/spoke\/[^/]+$/) && req.method === "DELETE") {
      const spokeName = decodeURIComponent(url.pathname.split("/").pop());
      unregisterSpoke(spokeName);
      if (spokeName === HUB_AGENT_CLUSTER || spokeName.toLowerCase() === HUB_AGENT_CLUSTER.toLowerCase()) {
        dbQuery("DELETE FROM kv_store WHERE key = $1", ["hub_agent_spoke"]).catch(() => {});
      }
      return sendJson(res, 200, { ok: true, message: `Spoke "${spokeName}" removed` });
    }

    // -----------------------------------------------------------------------
    // Agent API — receives reports from remote TCS agents on clusters
    // -----------------------------------------------------------------------
    // Legacy agent endpoints accept unauthenticated callers (older lightweight
    // agents). They may never overwrite a cluster that a signed-in agent owns.
    const legacyRefuse = (name) => {
      if (req.user || !name) return false;
      const key = findClusterKey(String(name));
      const owned = hasSpoke(String(name)) || (key && _connectedAgents.get(key)?.source === "spoke");
      if (!owned) return false;
      SEC.recordEvent({ type: "blocked", severity: "warn", title: "Blocked · unsigned report for a managed cluster", detail: `${url.pathname} claimed ${name} without a credential`, cluster: String(name), path: url.pathname, client: SEC.clientOf(req) });
      sendJson(res, 401, { error: "This cluster is managed by a signed-in agent. Unsigned reports are refused." });
      return true;
    };
    if (url.pathname === "/api/agent/register" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { clusterName, platform, agentVersion, agentType, capabilities, apiUrl: agentApiUrl, actionsEnabled } = body;
      if (!clusterName) return sendJson(res, 400, { error: "clusterName required" });
      if (legacyRefuse(clusterName)) return;

      // Merge with existing entry: match by exact name, case-insensitive name, or API URL
      const existingKey = findClusterKey(clusterName, agentApiUrl);
      const existing = existingKey ? _connectedAgents.get(existingKey) : null;

      const entry = {
        ...(existing || {}),
        clusterName: existing?.clusterName || clusterName,
        platform: platform || existing?.platform,
        agentVersion,
        agentType: agentType || "standard",
        capabilities,
        actionsEnabled: actionsEnabled === true,
        registeredAt: existing?.registeredAt || new Date().toISOString(),
        lastReport: existing?.lastReport || null,
        status: "registered",
        source: existing?.source === "dashboard" ? "dashboard" : "agent",
        apiUrl: existing?.apiUrl || agentApiUrl || null,
        token: existing?.token || null,
      };

      // Remove old key if name changed (case mismatch)
      if (existingKey && existingKey !== entry.clusterName) {
        _connectedAgents.delete(existingKey);
      }
      _connectedAgents.set(entry.clusterName, entry);
      saveClustersToDB().catch(() => {});
      console.error(`[agent] Registered: ${entry.clusterName} (${platform}) agent v${agentVersion}${existingKey ? " (merged with " + existingKey + ")" : ""}`);

      const HUB_AGENT_VERSION = "1.2.0";
      return sendJson(res, 200, { ok: true, message: `Agent "${entry.clusterName}" registered`, hubVersion: HUB_AGENT_VERSION });
    }

    // Heartbeat protocol v1 — lightweight 30 s ping from agents
    // Thresholds: <90 s = healthy, 90-300 s = stale, >300 s = unreachable
    if (url.pathname === "/api/agent/heartbeat" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { clusterName, seq, ts, uptime, memMB, healthy, lastReportAge, mcpVersion, buildHash, startedAt: agentStartedAt } = body;
      if (!clusterName) return sendJson(res, 400, { error: "clusterName required" });
      if (legacyRefuse(clusterName)) return;
      const key = findClusterKey(clusterName) || clusterName;
      const agent = _connectedAgents.get(key);
      if (agent) {
        agent.lastHeartbeat = new Date().toISOString();
        agent.heartbeatSeq = seq || 0;
        agent.agentUptime = uptime;
        agent.agentMemMB = memMB;
        agent.agentHealthy = healthy !== false;
        agent.lastReportAge = lastReportAge;
        if (mcpVersion) agent.mcpVersion = mcpVersion;
        if (buildHash) agent.buildHash = buildHash;
        if (agentStartedAt) agent.mcpStartedAt = agentStartedAt;
        _connectedAgents.set(key, agent);
      }
      return sendJson(res, 200, { ok: true, hubVersion: MCP_VERSION });
    }

    if (url.pathname === "/api/agent/report" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { clusterName, platform, report } = body;
      if (!clusterName || !report) return sendJson(res, 400, { error: "clusterName and report required" });
      if (legacyRefuse(clusterName)) return;

      // Find existing entry by name (case-insensitive) to avoid duplicates
      const existingKey = findClusterKey(clusterName);
      const key = existingKey || clusterName;
      const agent = _connectedAgents.get(key) || { clusterName: key, platform };

      agent.lastReport = report;
      agent.lastReportTime = new Date().toISOString();
      agent.status = "live";
      if (!agent.source) agent.source = "agent";

      // Re-compute health on hub side using operators+nodes formula
      // to override any stale agent-side health calculation
      if (report.clusterHealth) {
        const degradedOps = report.clusterOperators?.degraded || 0;
        const totalN = report.nodes?.total || 0;
        const readyN = report.nodes?.ready || 0;
        if (degradedOps > 0) report.clusterHealth.status = "Degraded";
        else if (readyN < totalN) report.clusterHealth.status = "Warning";
        else report.clusterHealth.status = "Healthy";
      }

      // Clean up duplicate if agent reports under a different case
      if (existingKey && existingKey !== clusterName && !_connectedAgents.has(existingKey)) {
        // no-op, already using correct key
      }
      _connectedAgents.set(key, agent);
      saveClustersToDB().catch(() => {});
      // Phase 1: persist this cluster's snapshot to the per-cluster store.
      if (CLUSTER_STORE_ENABLED) {
        saveClusterSnapshot(key, platform || "kubernetes", report).catch((e) =>
          console.warn(`[store] snapshot save failed for ${key}:`, e.message)
        );
      }
      try {
        updateClusterDigest({
          cluster: key,
          version: report.clusterHealth?.version || report.version,
          platform: platform || "kubernetes",
          nodeCount: report.nodes?.total,
          readyNodes: report.nodes?.ready,
        });
      } catch {}
      const issues = report.pods?.issues?.length || 0;
      if (issues > 0) {
        console.error(`[agent] ${key}: ${issues} issues detected`);
      }
      return sendJson(res, 200, { ok: true, received: key });
    }

    // Phase 1: store observability — confirm the per-cluster snapshot store is
    // active and report how many clusters have persisted snapshots.
    if (url.pathname === "/api/hub/store/status" && req.method === "GET") {
      if (!CLUSTER_STORE_ENABLED) {
        return sendJson(res, 200, { enabled: false, mode: "in-memory", message: "Cluster snapshot store is disabled (CLUSTER_STORE_ENABLED=false)" });
      }
      try {
        const snapshots = await loadAllClusterSnapshots();
        return sendJson(res, 200, {
          enabled: true,
          mode: "postgres",
          dbConnected: await dbEnabled(),
          clusterCount: snapshots.length,
          clusters: snapshots.map((s) => ({
            cluster: s.cluster,
            platform: s.platform,
            reportedAt: s.reportedAt,
            ageSec: Math.round((Date.now() - new Date(s.reportedAt).getTime()) / 1000),
          })),
        });
      } catch (e) {
        return sendJson(res, 200, { enabled: true, mode: "postgres", dbConnected: false, error: e.message });
      }
    }

    if (url.pathname === "/api/agent/status" && req.method === "GET") {
      const agents = [];
      for (const [key, agent] of _connectedAgents) {
        // A report without what the cluster runs on is from before its agent
        // was updated (or its first, too early): fetch a fresh one in the
        // background, at most once a minute, whatever registered the spoke.
        if (agent.spokeUrl && !agent.lastReport?.compute?.infra && Date.now() - (agent._summaryFetchedAt || 0) > 60_000) {
          fetchSpokeSummary(key, agent.spokeUrl).catch(() => {});
        }
        const elapsed = agent.lastReportTime
          ? (Date.now() - new Date(agent.lastReportTime).getTime()) / 1000
          : null;
        agents.push({
          ...agent,
          name: key,
          token: undefined,
          hasToken: !!agent.token,
          mcpVersion: agent.mcpVersion || null,
          buildHash: agent.buildHash || null,
          mcpStartedAt: agent.mcpStartedAt || null,
          outdated: agent.mcpVersion ? agent.mcpVersion !== MCP_VERSION : null,
          status: elapsed !== null && elapsed < 300 ? "live" : elapsed !== null ? "stale" : "registered",
          lastReport: undefined,
          summary: agent.lastReport ? (() => {
            const _rpt = agent.lastReport;
            const _degOps = _rpt.clusterOperators?.degraded || 0;
            const _totN = _rpt.nodes?.total || 0;
            const _rdyN = _rpt.nodes?.ready || 0;
            const _hlth = _degOps > 0 ? "degraded" : (_rdyN < _totN ? "warning" : "healthy");
            const _evts = _rpt.events?.recent || [];
            const _critAlerts = _evts.filter(e => e.reason === "BackOff" || e.reason === "Failed" || e.reason === "Unhealthy" || e.reason === "OOMKilling").length + (_degOps > 0 ? _degOps : 0);
            const _warnAlerts = _evts.filter(e => e.reason !== "Normal" && e.reason !== "BackOff" && e.reason !== "Failed" && e.reason !== "Unhealthy" && e.reason !== "OOMKilling").length;
            const _connType = hasCredentials(agent.clusterName) ? "direct" : hasActiveChannel(agent.clusterName) ? "agent" : "spoke";
            return {
              version: _rpt.openshiftVersion || _rpt.kubernetesVersion || "",
              health: _hlth,
              nodes: `${_rdyN}/${_totN}`,
              pods: { running: _rpt.pods?.running || 0, total: _rpt.pods?.total || 0 },
              issues: _rpt.pods?.issues?.length || 0,
              warnings: _rpt.events?.warnings || 0,
              operators: { total: _rpt.clusterOperators?.total || 0, healthy: _rpt.clusterOperators?.healthy || 0, degraded: _degOps },
              alerts: { critical: _critAlerts, warning: _warnAlerts },
              cpu: _rpt.resourceSummary?.cpuPercent || null,
              memory: _rpt.resourceSummary?.memoryPercent || null,
              // Older spokes send no compute block: their card still shows the vCPU capacity.
              compute: _rpt.compute || (_rpt.resourceSummary?.totalCPU ? { vcpu: _rpt.resourceSummary.totalCPU, cpuPct: null, gpus: 0, migSlices: 0, gpuModel: null, gpuPct: null, partial: true } : null),
              connectionType: _connType,
            };
          })() : null,
        });
      }
      // hubAgentDeployed: whether this cluster's own MCP agent pod is running.
      // The picker hides the hub card (like any other cluster) until it registers.
      return sendJson(res, 200, { agents, hubVersion: MCP_VERSION, hubAgentDeployed: hasSpoke(HUB_AGENT_CLUSTER) });
    }

    if (url.pathname.startsWith("/api/agent/scan/") && req.method === "GET") {
      const name = decodeURIComponent(url.pathname.split("/api/agent/scan/")[1]);
      const agent = _connectedAgents.get(name);
      if (!agent) return sendJson(res, 404, { error: "Agent not found" });
      return sendJson(res, 200, {
        clusterName: agent.clusterName,
        platform: agent.platform,
        lastReportTime: agent.lastReportTime,
        report: agent.lastReport,
      });
    }

    // -----------------------------------------------------------------------
    // Agent Bridge — bidirectional SSE channel for real-time tool invocation
    // -----------------------------------------------------------------------

    // Agent SSE channel — bidirectional bridge
    if (url.pathname === "/api/agent/channel" && req.method === "GET") {
      const clusterName = url.searchParams.get("cluster");
      if (!clusterName) return sendJson(res, 400, { error: "cluster parameter required" });
      handleAgentChannel(req, res, clusterName);
      return; // SSE — don't end response
    }

    // Agent registers its available tools
    if (url.pathname === "/api/agent/channel/register-tools" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { clusterName, tools } = body;
      if (!clusterName) return sendJson(res, 400, { error: "clusterName required" });
      handleToolRegistration(clusterName, tools || {});
      return sendJson(res, 200, { ok: true });
    }

    // Agent sends tool execution result
    if (url.pathname === "/api/agent/tool-response" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { requestId, clusterName, result } = body;
      if (!requestId) return sendJson(res, 400, { error: "requestId required" });
      const handled = handleToolResponse(requestId, clusterName, result);
      return sendJson(res, 200, { ok: handled });
    }

    // Get bridge channel status
    if (url.pathname === "/api/agent/channels" && req.method === "GET") {
      return sendJson(res, 200, { channels: getChannelStatus() });
    }

    // RBAC manifest — returns desired ClusterRole rules for a platform.
    // Honors the cluster's actions opt-in (or ?actions=true) to include
    // scoped write verbs for remote scale/restart/delete/cordon.
    if (url.pathname === "/api/agent/rbac-manifest" && req.method === "GET") {
      const platform = url.searchParams.get("platform") || "k8s";
      const clusterParam = url.searchParams.get("cluster");
      const agent = clusterParam ? _connectedAgents.get(findClusterKey(clusterParam) || clusterParam) : null;
      const withActions = url.searchParams.get("actions") === "true" || agent?.actionsEnabled === true;
      return sendJson(res, 200, { version: "1.2.0", actions: withActions, rules: buildDesiredRBACRules(platform, withActions) });
    }

    // Agent YAML download — returns the full deployment manifest for a registered cluster.
    // Usage: curl -O <hub>/api/agent/yaml/<clusterName>
    {
      const yamlMatch = url.pathname.match(/^\/api\/agent\/yaml\/([^/]+)$/);
      if (yamlMatch && req.method === "GET") {
        const rawName = decodeURIComponent(yamlMatch[1]);
        const clusterName = findClusterKey(rawName) || rawName;
        const agent = _connectedAgents.get(clusterName);
        const proto = req.headers["x-forwarded-proto"] || "https";
        const hubUrl = process.env.HUB_EXTERNAL_URL || process.env.HUB_SERVER_URL || `${proto}://${req.headers.host}`;
        // A one-time code (from Connect New Cluster) or an admin login. The file
        // carries a credential for this cluster only — never the hub token.
        const code = url.searchParams.get("code");
        let grant = null;
        if (code) {
          const client = SEC.clientOf(req);
          if (SEC.codeAttemptsBlocked(client)) return sendJson(res, 429, { error: "Too many wrong codes; try again in 10 minutes" });
          grant = SEC.consumeCode(code, "join", rawName, client);
          if (!grant) {
            SEC.recordEvent({ type: "blocked", title: "Blocked · install file with a wrong or used code", detail: `cluster ${rawName}`, path: url.pathname, client });
            return sendJson(res, 401, { error: "This code is wrong, expired or already used. Create a new one in Connect New Cluster." });
          }
        } else if (getAuthMode() !== "none" && !(req.user && checkPermission(req, "manage"))) {
          const selfProbe = req.headers["x-tcs-self-check"] === "1" && /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket?.remoteAddress || "");
          if (!selfProbe) SEC.recordEvent({ type: "blocked", title: "Blocked · install file requested without a code", path: url.pathname, client: SEC.clientOf(req) });
          return sendJson(res, 401, { error: "Install files need a one-time code from Connect New Cluster, or an admin login" });
        }
        let clusterCred = "";
        try { clusterCred = SEC.issueCredential(grant?.cluster || agent?.clusterName || clusterName, grant?.by || req.user?.name || null); }
        catch (e) { return sendJson(res, e.status || 503, { error: e.message }); }
        const platform = grant?.platform || url.searchParams.get("platform") || agent?.platform || "openshift";
        const yaml = generateAgentYAML(platform, grant?.cluster || agent?.clusterName || clusterName, grant?.apiUrl || agent?.apiUrl || "", grant ? grant.allowActions : !!agent?.actionsEnabled, hubUrl, clusterCred);
        res.writeHead(200, {
          "Content-Type": "application/x-yaml",
          "Content-Disposition": `attachment; filename=agentic-ai-agent-${platform}.yaml`,
        });
        return res.end(yaml);
      }
    }

    // Agent YAML command helper — returns JSON with curl, kubectl/oc apply, and the full YAML.
    // Usage: curl <hub>/api/agent/yaml-cmd/<clusterName>
    {
      const yamlCmdMatch = url.pathname.match(/^\/api\/agent\/yaml-cmd\/([^/]+)$/);
      if (yamlCmdMatch && req.method === "GET") {
        const rawName = decodeURIComponent(yamlCmdMatch[1]);
        const clusterName = findClusterKey(rawName) || rawName;
        const agent = _connectedAgents.get(clusterName);
        const proto = req.headers["x-forwarded-proto"] || "https";
        const hubUrl = process.env.HUB_EXTERNAL_URL || process.env.HUB_SERVER_URL || `${proto}://${req.headers.host}`;
        const platform = url.searchParams.get("platform") || agent?.platform || "openshift";
        const cli = platform === "openshift" ? "oc" : "kubectl";
        let clusterCred = "";
        try { clusterCred = SEC.issueCredential(agent?.clusterName || clusterName, req.user?.name || null); }
        catch (e) { return sendJson(res, e.status || 503, { error: e.message }); }
        const yaml = generateAgentYAML(platform, agent?.clusterName || clusterName, agent?.apiUrl || "", !!agent?.actionsEnabled, hubUrl, clusterCred);
        const encodedName = encodeURIComponent(clusterName);
        const oneTime = SEC.createCode({ kind: "join", cluster: agent?.clusterName || clusterName, platform, allowActions: !!agent?.actionsEnabled, apiUrl: agent?.apiUrl || "", by: req.user?.name || null });
        return sendJson(res, 200, {
          curl: `curl -fsSL "${hubUrl}/api/agent/yaml/${encodedName}?code=${oneTime.code}" | ${cli} apply -f -`,
          codeExpiresAt: oneTime.expiresAt,
          apply: `${cli} apply -f agentic-ai-agent-${platform}.yaml`,
          yaml,
        });
      }
    }

    // Sync RBAC — push RBAC update to a specific agent or all agents (manual trigger)
    if (url.pathname === "/api/agent/push-rbac-update" && req.method === "POST") {
      const body = await readJsonBody(req);
      const target = body.clusterName;
      const event = { type: "rbac_update", version: "1.2.0", triggeredAt: new Date().toISOString() };
      if (target) {
        const sent = pushEventToAgent(target, event);
        return sendJson(res, 200, { ok: sent, target, message: sent ? "RBAC sync pushed" : "Agent not connected via SSE" });
      }
      const count = broadcastEvent(event);
      return sendJson(res, 200, { ok: true, agentsNotified: count });
    }

    // Redeploy — trigger rolling restart of agent deployment (after image rebuild)
    if (url.pathname === "/api/agent/rollout-restart" && req.method === "POST") {
      const body = await readJsonBody(req);
      const target = body.clusterName;
      const event = { type: "rollout_restart", triggeredAt: new Date().toISOString() };
      if (target) {
        const sent = pushEventToAgent(target, event);
        return sendJson(res, 200, { ok: sent, target, message: sent ? "Rollout restart triggered" : "Agent not connected via SSE" });
      }
      const count = broadcastEvent(event);
      return sendJson(res, 200, { ok: true, agentsNotified: count });
    }

    // -----------------------------------------------------------------------
    // Per-cluster agent management (kebab menu actions on cluster cards)
    // These resolve the cluster name from the URL path and wrap existing
    // bridge/registry primitives so the dashboard can act on a single agent.
    // -----------------------------------------------------------------------
    {
      const perAgentMatch = url.pathname.match(/^\/api\/agent\/([^/]+)\/(status|health-check|reconnect|rbac-sync|redeploy)$/);
      if (perAgentMatch) {
        const rawName = decodeURIComponent(perAgentMatch[1]);
        const action = perAgentMatch[2];
        const clusterName = findClusterKey(rawName) || rawName;
        const agent = _connectedAgents.get(clusterName);

        // Status Check — return the agent's last report summary + connection state
        if (action === "status" && req.method === "GET") {
          if (!agent) return sendJson(res, 404, { error: `Agent "${rawName}" not found` });
          const elapsed = agent.lastReportTime
            ? (Date.now() - new Date(agent.lastReportTime).getTime()) / 1000
            : null;
          const channels = getChannelStatus();
          return sendJson(res, 200, {
            clusterName: agent.clusterName,
            platform: agent.platform,
            agentVersion: agent.agentVersion || null,
            mcpVersion: agent.mcpVersion || null,
            buildHash: agent.buildHash || null,
            mcpStartedAt: agent.mcpStartedAt || null,
            hubVersion: MCP_VERSION,
            outdated: agent.mcpVersion ? agent.mcpVersion !== MCP_VERSION : null,
            status: elapsed !== null && elapsed < 300 ? "live" : elapsed !== null ? "stale" : "registered",
            registeredAt: agent.registeredAt || null,
            lastReportTime: agent.lastReportTime || null,
            lastHeartbeat: agent.lastHeartbeat || null,
            lastReportAgeSec: elapsed !== null ? Math.round(elapsed) : null,
            bridgeConnected: !!channels[clusterName],
            actionsEnabled: !!agent.actionsEnabled,
            summary: agent.lastReport ? {
              version: agent.lastReport.openshiftVersion || agent.lastReport.kubernetesVersion || "",
              health: agent.lastReport.clusterHealth?.status || "",
              nodes: `${agent.lastReport.nodes?.ready || 0}/${agent.lastReport.nodes?.total || 0}`,
              pods: agent.lastReport.pods?.total || 0,
              issues: agent.lastReport.pods?.issues?.length || 0,
              warnings: agent.lastReport.events?.warnings || 0,
            } : null,
          });
        }

        // Verify Health — 3-tier: spoke proxy → SSE bridge → direct API
        if (action === "health-check" && req.method === "POST") {
          if (!agent) return sendJson(res, 404, { error: `Agent "${rawName}" not found` });

          // 1. Try spoke proxy
          const spokeUrl = getSpokeUrl(clusterName);
          if (spokeUrl) {
            try {
              const proxyRes = await fedFetch(`${spokeUrl}/api/cluster/health-check`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: AbortSignal.timeout(30000),
              });
              const data = await proxyRes.json().catch(() => ({}));
              agent.lastHealthCheck = new Date().toISOString();
              agent.lastHealthResult = data;
              return sendJson(res, 200, { ...data, ok: data.ok !== false, target: clusterName, proxiedTo: spokeUrl });
            } catch (err) {
              // Fall through
            }
          }

          // 2. Try SSE agent bridge
          try {
            const result = await invokeAgentTool(clusterName, "health_check", {});
            agent.lastHealthCheck = new Date().toISOString();
            agent.lastHealthResult = result;
            return sendJson(res, 200, { ok: true, target: clusterName, message: "Health check complete", result });
          } catch (e) {
            // Fall through to direct API
          }

          // 3. Try direct API (read nodes + operators)
          const _hasCreds = hasCredentials(clusterName) || (agent.apiUrl && agent.token);
          if (_hasCreds) {
            try {
              const { withClusterDirect, upsert: _credsUpsert } = await import("./utils/cluster-credentials.js");
              const { withRemoteCluster, ocpFetch } = await import("./utils/openshift-client.js");
              if (!hasCredentials(clusterName) && agent.apiUrl && agent.token) {
                await _credsUpsert(clusterName, agent.apiUrl, agent.token, agent.platform || "openshift", clusterName);
              }
              const checks = await withClusterDirect(clusterName, async () => {
                const result = {};
                const nodesRes = await ocpFetch("/api/v1/nodes").catch(() => null);
                if (nodesRes?.ok) {
                  const parsed = await nodesRes.json().catch(() => ({}));
                  const nodes = parsed.items || [];
                  const ready = nodes.filter(n => (n.status?.conditions || []).some(c => c.type === "Ready" && c.status === "True")).length;
                  result.nodes = { total: nodes.length, ready };
                }
                const opsRes = await ocpFetch("/apis/config.openshift.io/v1/clusteroperators").catch(() => null);
                if (opsRes?.ok) {
                  const parsed = await opsRes.json().catch(() => ({}));
                  const ops = parsed.items || [];
                  const degraded = ops.filter(o => (o.status?.conditions || []).some(c => c.type === "Degraded" && c.status === "True"));
                  result.operators = { total: ops.length, healthy: ops.length - degraded.length, degraded: degraded.length, degradedNames: degraded.map(o => o.metadata?.name) };
                }
                result.apiServer = { reachable: true };
                return result;
              });
              const overall = (checks.operators?.degraded > 0) ? "degraded" : (checks.nodes && checks.nodes.ready < checks.nodes.total) ? "warning" : "healthy";
              agent.lastHealthCheck = new Date().toISOString();
              agent.lastHealthResult = checks;
              return sendJson(res, 200, { ok: true, target: clusterName, health: overall, checks, message: `Health via direct API: ${overall}`, via: "direct-api" });
            } catch (err) {
              // Fall through to cached report
            }
          }

          // 4. Fall back to last cached report
          if (agent.lastReport) {
            const lr = agent.lastReport;
            const health = lr.clusterHealth?.status || "unknown";
            return sendJson(res, 200, {
              ok: true,
              target: clusterName,
              health,
              via: "cached-report",
              message: `Using cached agent report (${agent.lastReportTime ? new Date(agent.lastReportTime).toLocaleString() : "unknown time"})`,
              checks: {
                nodes: lr.nodes || {},
                operators: lr.operators || {},
                pods: lr.pods || {},
                cachedAt: agent.lastReportTime,
              },
            });
          }

          return sendJson(res, 200, { ok: false, target: clusterName, message: "No spoke, SSE bridge, direct API credentials, or cached data available. Deploy the agent YAML on the target cluster to enable health checks." });
        }

        // Reconnect — 3-tier: SSE signal → spoke proxy restart → direct API pod restart
        if (action === "reconnect" && req.method === "POST") {
          // 1. Try SSE signal
          const event = { type: "reconnect", triggeredAt: new Date().toISOString() };
          const sent = pushEventToAgent(clusterName, event);
          if (sent) return sendJson(res, 200, { ok: true, target: clusterName, message: "Reconnect signal sent — agent will re-establish its connection" });

          // 2. Try spoke proxy restart (triggers agent pod restart which forces reconnect)
          const spokeUrl = getSpokeUrl(clusterName);
          if (spokeUrl) {
            try {
              const proxyRes = await fedFetch(`${spokeUrl}/api/cluster/redeploy`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: AbortSignal.timeout(30000),
              });
              const data = await proxyRes.json().catch(() => ({}));
              if (proxyRes.ok) return sendJson(res, 200, { ok: true, target: clusterName, message: "Agent pod restarted via spoke — will reconnect within 60 seconds", proxiedTo: spokeUrl });
            } catch (err) {
              // Fall through
            }
          }

          // 3. Try direct API to restart agent pod
          const _hasReconnCreds = hasCredentials(clusterName) || (agent?.apiUrl && agent?.token);
          if (_hasReconnCreds) {
            try {
              const { withClusterDirect, upsert: _credsUpsert2 } = await import("./utils/cluster-credentials.js");
              const { ocpFetch } = await import("./utils/openshift-client.js");
              if (!hasCredentials(clusterName) && agent?.apiUrl && agent?.token) {
                await _credsUpsert2(clusterName, agent.apiUrl, agent.token, agent.platform || "openshift", clusterName);
              }
              await withClusterDirect(clusterName, async () => {
                const nsRes = await ocpFetch("/api/v1/namespaces").catch(() => null);
                const nsList = nsRes ? (await nsRes.json().catch(() => ({}))).items || [] : [];
                const agentNs = nsList.find(n => n.metadata?.name === "tcs-agentic-system" || n.metadata?.name === "openshift-tcs-agentic");
                const ns = agentNs?.metadata?.name || "tcs-agentic-system";
                const patch = JSON.stringify({ spec: { template: { metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": new Date().toISOString() } } } } });
                const patchRes = await ocpFetch(`/apis/apps/v1/namespaces/${ns}/deployments/tcs-agentic-ai`, {
                  method: "PATCH",
                  headers: { "Content-Type": "application/strategic-merge-patch+json" },
                  body: patch,
                });
                if (!patchRes.ok) throw new Error(`Patch failed: ${patchRes.status}`);
              });
              return sendJson(res, 200, { ok: true, target: clusterName, message: "Agent pod restarted via direct API — will reconnect within 60 seconds", via: "direct-api" });
            } catch (err) {
              // Fall through to guidance
            }
          }

          return sendJson(res, 200, {
            ok: false,
            target: clusterName,
            message: "Agent is not connected via SSE and no spoke or direct API credentials are available to restart it. Ensure the agent pod is deployed and running on the target cluster.",
            guidance: [
              "1. Verify agent pod is running: kubectl get pods -n tcs-agentic-system",
              "2. Check agent logs: kubectl logs -n tcs-agentic-system deploy/tcs-agentic-ai",
              "3. If not deployed, use 'Connect a Cluster' to get the deployment YAML",
            ],
          });
        }

        // Sync RBAC — push an RBAC update event to this agent
        if (action === "rbac-sync" && req.method === "POST") {
          const event = { type: "rbac_update", version: "1.2.0", triggeredAt: new Date().toISOString() };
          const sent = pushEventToAgent(clusterName, event);
          return sendJson(res, 200, { ok: sent, target: clusterName, message: sent ? "RBAC sync pushed" : "Agent not connected via SSE" });
        }

        // Redeploy — proxy rollout restart to spoke, SSE bridge, or direct API
        if (action === "redeploy" && req.method === "POST") {
          // 1. Try spoke proxy
          const spokeUrl = getSpokeUrl(clusterName);
          if (spokeUrl) {
            try {
              const proxyRes = await fedFetch(`${spokeUrl}/api/cluster/redeploy`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: AbortSignal.timeout(30000),
              });
              const data = await proxyRes.json().catch(() => ({}));
              return sendJson(res, proxyRes.ok ? 200 : 502, { ...data, target: clusterName, proxiedTo: spokeUrl });
            } catch (err) {
              // Fall through to SSE/direct
            }
          }
          // 2. Try SSE agent bridge
          const event = { type: "rollout_restart", triggeredAt: new Date().toISOString() };
          const sent = pushEventToAgent(clusterName, event);
          if (sent) return sendJson(res, 200, { ok: true, target: clusterName, message: "Redeploy signal sent via agent bridge" });
          // 3. Try direct API access (Kubernetes PATCH to restart deployment)
          const _hasDeployCreds = hasCredentials(clusterName) || (agent?.apiUrl && agent?.token);
          if (_hasDeployCreds) {
            try {
              const { withClusterDirect, upsert: _credsUpsert3 } = await import("./utils/cluster-credentials.js");
              const { ocpFetch } = await import("./utils/openshift-client.js");
              if (!hasCredentials(clusterName) && agent?.apiUrl && agent?.token) {
                await _credsUpsert3(clusterName, agent.apiUrl, agent.token, agent.platform || "openshift", clusterName);
              }
              const result = await withClusterDirect(clusterName, async () => {
                const nsRes = await ocpFetch("/api/v1/namespaces").catch(() => null);
                const nsList = nsRes ? (await nsRes.json().catch(() => ({}))).items || [] : [];
                const agentNs = nsList.find(n => n.metadata?.name === "tcs-agentic-system" || n.metadata?.name === "openshift-tcs-agentic");
                const ns = agentNs?.metadata?.name || "tcs-agentic-system";
                const patch = JSON.stringify({ spec: { template: { metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": new Date().toISOString() } } } } });
                const patchRes = await ocpFetch(`/apis/apps/v1/namespaces/${ns}/deployments/tcs-agentic-ai`, {
                  method: "PATCH",
                  headers: { "Content-Type": "application/strategic-merge-patch+json" },
                  body: patch,
                });
                if (!patchRes.ok) throw new Error(`Patch failed: ${patchRes.status}`);
                return { ok: true, namespace: ns };
              });
              return sendJson(res, 200, { ok: true, target: clusterName, message: `Rollout restart triggered via direct API on ${result.namespace}` });
            } catch (err) {
              // Fall through to failure message
            }
          }
          return sendJson(res, 200, { ok: false, target: clusterName, message: "No spoke, agent bridge, or direct API credentials — cannot redeploy remotely" });
        }
      }

      // Remove Cluster — DELETE /api/agent/:name — drop from all registries
      const delMatch = url.pathname.match(/^\/api\/agent\/([^/]+)$/);
      if (delMatch && req.method === "DELETE") {
        const rawName = decodeURIComponent(delMatch[1]);
        const clusterName = findClusterKey(rawName) || rawName;
        const existed = _connectedAgents.delete(clusterName);
        try { pushEventToAgent(clusterName, { type: "deregister", triggeredAt: new Date().toISOString() }); } catch { /* best effort */ }
        // Clean up spoke registry
        try { unregisterSpoke(clusterName); } catch { /* best effort */ }
        // Clean up stored credentials (direct-access)
        try { await clusterCredsRemove(clusterName); } catch { /* best effort */ }
        // Clean up cluster snapshot from DB
        if (CLUSTER_STORE_ENABLED) {
          try { await deleteClusterSnapshot(clusterName); } catch { /* best effort */ }
        }
        return sendJson(res, existed ? 200 : 404, {
          ok: existed,
          target: clusterName,
          message: existed ? `Cluster "${clusterName}" removed from all registries` : `Cluster "${rawName}" not found`,
        });
      }
    }

    // LLM Settings API
    if (url.pathname === "/api/settings/llm" && req.method === "GET") {
      await handleLLMSettingsGet(req, res);
      return;
    }
    if (url.pathname === "/api/settings/llm" && req.method === "POST") {
      await handleLLMSettingsPost(req, res);
      return;
    }
    if (url.pathname === "/api/settings/llm/test" && req.method === "POST") {
      await handleLLMSettingsTest(req, res);
      return;
    }

    // ServiceNow settings — /api/settings/servicenow
    if (url.pathname === "/api/settings/servicenow" && req.method === "GET") {
      await handleServiceNowSettingsGet(req, res);
      return;
    }
    if (url.pathname === "/api/settings/servicenow" && req.method === "POST") {
      // A new instance: tickets raised in the previous one are never updated again.
      const ORCHs = await import("./services/incident-orchestrator.js");
      const prevSnow = ORCHs.currentSnowInstance();
      await handleServiceNowSettingsPost(req, res);
      const nowSnow = ORCHs.currentSnowInstance();
      if (prevSnow && nowSnow && prevSnow !== nowSnow) {
        try {
          const n = await ORCHs.markOtherInstanceTickets(prevSnow);
          const { kvStore } = await import("./utils/kv-store.js");
          await kvStore.set("servicenow_instance_last", { host: nowSnow, at: new Date().toISOString(), previous: prevSnow });
          logAuditTrailEvent({ type: "config_change", severity: "info", title: `ServiceNow instance changed: ${prevSnow} → ${nowSnow}`, details: { previousInstanceTickets: n }, username: req.user?.name || "admin", source: "servicenow" }).catch(() => {});
        } catch (e) { console.error("[servicenow] marking previous-instance tickets:", e.message); }
      }
      return;
    }
    if (url.pathname === "/api/settings/servicenow/test" && req.method === "POST") {
      await handleServiceNowSettingsTest(req, res);
      return;
    }

    // vCenter settings — /api/settings/vcenter
    // The agent's OWN read-only credential, separate from the MTV provider's.
    // It buys the two things Forklift's inventory cannot carry: tags, which
    // live in vAPI, and performance history, which lives behind QueryPerf.
    if (url.pathname === "/api/settings/vcenter" && req.method === "GET") {
      await handleVcenterSettingsGet(req, res);
      return;
    }
    if (url.pathname === "/api/settings/vcenter" && req.method === "POST") {
      await handleVcenterSettingsPost(req, res);
      return;
    }
    // Which source providers exist on the active cluster, and what credential
    // each one resolves to. The settings screen lists providers rather than
    // asking for a URL, because the URL is MTV's to know.
    if (url.pathname === "/api/settings/vcenter/providers" && req.method === "GET") {
      try {
        const registry = await import("./services/vcenter-registry.js");
        // This route lives in a different handler from the migration routes,
        // so vm-migration.js has to be imported here rather than borrowed from
        // a `mig` that happens to be bound a few thousand lines away.
        const mtvSvc = await import("./services/vm-migration.js");
        const store = await vcSettingsStore().catch(() => ({}));
        const mtv = await withClusterContext(url, async () => mtvSvc.checkMtvReadiness()).catch((e) => ({ __err: e.message }));
        if (mtv?.__err || !Array.isArray(mtv?.sources)) {
          // 200 with a reason, not a 500. The console renders the reason; a
          // 500 would render as nothing at all, and nothing reads as fine.
          return sendJson(res, 200, {
            providers: [], useMtvSecret: store.useMtvSecret !== false,
            error: `MTV providers could not be read on this cluster${mtv?.__err ? ` — ${mtv.__err}` : ""}.`,
          });
        }
        const rows = registry.registryStatus(mtv.sources, store);
        // Resolve each one for real, so a provider covered by MTV's own secret
        // shows as configured rather than as a gap the operator must fill.
        const resolved = [];
        for (const r of rows) {
          const p = mtv.sources.find((sp) => sp.uid === r.uid) || null;
          const cred = await withClusterContext(url, async () => registry.resolveForProvider(
            p, store, async (n, ns) => ocpGet(`/api/v1/namespaces/${ns}/secrets/${n}`),
          )).catch(() => null);
          resolved.push({ ...r, secret: p?.secret || null,
            configured: cred?.configured ?? r.configured,
            source: cred?.source ?? r.source,
            reason: cred?.configured ? null : (cred?.reason || r.reason) });
        }
        return sendJson(res, 200, { providers: resolved, useMtvSecret: store.useMtvSecret !== false });
      } catch (err) { return sendJson(res, 500, { error: err.message }); }
    }
    // Does this provider's vCenter actually ANSWER? Separate from /providers,
    // which only resolves a credential — and a resolved credential is a
    // promise, not an observation. Claiming "reading vCenter" on the strength
    // of having a password is exactly the overclaim this exists to remove.
    if (url.pathname === "/api/settings/vcenter/probe" && req.method === "GET") {
      try {
        const registry = await import("./services/vcenter-registry.js");
        const mtvSvc = await import("./services/vm-migration.js");
        const wanted = url.searchParams.get("provider") || "";
        const store = await vcSettingsStore().catch(() => ({}));
        const mtv = await withClusterContext(url, async () => mtvSvc.checkMtvReadiness()).catch(() => null);
        const p = (mtv?.sources || []).find((sp) => sp.uid === wanted || sp.name === wanted) || null;
        if (!p) return sendJson(res, 200, { reachable: false, error: "That source provider is not reported by MTV on this cluster." });

        const cfg = await withClusterContext(url, async () => registry.resolveForProvider(
          p, store, async (n, ns) => ocpGet(`/api/v1/namespaces/${ns}/secrets/${n}`),
        )).catch(() => null);
        if (!cfg?.configured) {
          return sendJson(res, 200, { reachable: false, credential: cfg?.source || "none", error: cfg?.reason || "No credential resolved." });
        }

        const started = Date.now();
        const { vcFetch } = await import("./utils/vcenter-client.js");
        // Two surfaces, because either can be unavailable on its own: tags are
        // vAPI and sizing is the Web Services API. A single tick would say
        // nothing about which half of the report will be blank.
        const tags = await vcFetch("/api/cis/tagging/tag", { cfg }).then((t) => (Array.isArray(t) ? t.length : 0)).catch((e) => e);
        const perfSvc = await import("./services/vcenter-perf.js");
        const perf = await perfSvc.readVcenterUtilisation([], { days: 1, cfg }).catch((e) => ({ source: "error", reason: e.message }));

        return sendJson(res, 200, {
          reachable: !(tags instanceof Error),
          credential: cfg.source, vcenter: cfg.url, user: cfg.user,
          ms: Date.now() - started,
          tagsDefined: tags instanceof Error ? null : tags,
          tagsError: tags instanceof Error ? tags.message : null,
          perfReadable: perf.source !== "error",
          perfError: perf.source === "error" ? perf.reason : null,
        });
      } catch (err) { return sendJson(res, 200, { reachable: false, error: err.message }); }
    }

    if (url.pathname === "/api/settings/vcenter/test" && req.method === "POST") {
      await handleVcenterSettingsTest(req, res);
      return;
    }

    // LLM Chat API — /api/chat (POST)
    if (req.method === "POST" && url.pathname === "/api/chat") {
      if (enforceRateLimit(req, res, { burst: 20, refillPerSec: 0.5 })) return;
      await handleChatAPI(req, res);
      return;
    }

    // Vision — analyze an uploaded/pasted screenshot (pod list, events, logs)
    // Wrapped in cluster context so live reconciliation targets the right cluster.
    if (req.method === "POST" && url.pathname === "/api/chat/analyze-image") {
      if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.15 })) return;
      try { await withClusterContext(url, async () => { await handleImageAnalysisAPI(req, res); }); }
      catch (e) { if (!res.headersSent) sendJson(res, 500, { error: e.message }); }
      if (!res.headersSent) sendJson(res, 200, { error: "Image analysis unavailable." });
      return;
    }

    // Fleet AI — ask across ALL clusters (POST /api/fleet/chat)
    if (req.method === "POST" && url.pathname === "/api/fleet/chat") {
      if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.3 })) return;
      await handleFleetChatAPI(req, res);
      return;
    }

    // Multi-LLM comparison — /api/chat/compare (POST)
    if (req.method === "POST" && url.pathname === "/api/chat/compare") {
      await handleChatCompareAPI(req, res);
      return;
    }

    // Deep investigation — /api/chat/investigate (POST)
    if (req.method === "POST" && url.pathname === "/api/chat/investigate") {
      await handleChatInvestigateAPI(req, res);
      return;
    }

    // AI Runbooks — /api/chat/runbook (POST)
    if (req.method === "POST" && url.pathname === "/api/chat/runbook") {
      await handleChatRunbookAPI(req, res);
      return;
    }

    // Chat feedback — /api/chat/feedback (POST) & /api/chat/feedback/stats (GET)
    if (req.method === "POST" && url.pathname === "/api/chat/feedback") {
      await handleFeedbackAPI(req, res);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/chat/feedback/stats") {
      await handleFeedbackStatsAPI(req, res);
      return;
    }

    // Execute fix API — /api/execute (POST) — rate-limited
    if (req.method === "POST" && url.pathname === "/api/execute") {
      if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.2 })) return;
      await handleExecuteAPI(req, res);
      return;
    }

    // LLM risk analysis — /api/risk-analysis (POST)
    if (req.method === "POST" && url.pathname === "/api/risk-analysis") {
      if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
      await handleRiskAnalysisAPI(req, res);
      return;
    }

    // AI image vulnerability analysis — /api/ai/image-vuln-analysis (POST)
    if (req.method === "POST" && url.pathname === "/api/ai/image-vuln-analysis") {
      if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
      try { await withClusterContext(url, async () => { await handleImageVulnAnalysisAPI(req, res); }); }
      catch (e) { if (!res.headersSent) sendJson(res, 500, { findings: [], error: e.message }); }
      // Guarantee a JSON body even if withClusterContext skipped the handler
      // (e.g. selected cluster has no live bridge) — never leave the client
      // parsing an empty response ("Unexpected end of JSON input").
      if (!res.headersSent) sendJson(res, 200, { findings: [], error: "AI analysis unavailable for the selected cluster context." });
      return;
    }

    // ── Automation Hub · SOP Agent — extract text from an uploaded doc ──
    // Accepts a requirement document (.docx / .txt / .md / .yaml / .json) and
    // returns its plain text so the SOP Agent can generate manifests from it.
    if (req.method === "POST" && url.pathname === "/api/automation/extract-doc") {
      if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.2 })) return;
      try {
        const ct = req.headers["content-type"] || "";
        if (!ct.includes("multipart/form-data")) { sendJson(res, 400, { error: "Upload a file (multipart/form-data)." }); return; }
        const raw = await readRawBody(req);
        const parts = parseMultipart(raw, ct);
        const filePart = parts.find((p) => p.filename);
        if (!filePart) { sendJson(res, 400, { error: "No file uploaded." }); return; }
        const name = (filePart.filename || "").toLowerCase();
        let text = "";
        if (name.endsWith(".docx")) {
          // Tables survive as markdown pipe tables — they ARE the requirement
          // grammar, and the old prose flattening silently dropped them,
          // downgrading Word documents to the LLM path.
          const parsed = await parseDocx(filePart.data);
          text = sectionsToMarkdown(parsed) || parsed.rawText || "";
        } else if (name.endsWith(".pdf")) {
          try {
            // Import the lib path directly — pdf-parse's index.js has a debug
            // harness that throws under ESM.
            const pdf = (await import("pdf-parse/lib/pdf-parse.js")).default;
            const data = await pdf(filePart.data);
            text = data?.text || "";
          } catch (e) { sendJson(res, 200, { error: "Could not read the PDF: " + e.message + ". Try a text-based PDF, .docx, or paste the text." }); return; }
        } else if (name.endsWith(".doc")) {
          sendJson(res, 200, { error: "Legacy .doc isn't supported — save as .docx or .pdf, or paste the text." });
          return;
        } else {
          text = filePart.data.toString("utf8");
        }
        // Generous cap: a structured multi-tier requirement (12 tiers with env
        // and probe tables) runs well past the old 14k, and truncating one
        // silently drops tiers from the extraction.
        text = (text || "").trim().slice(0, 60000);
        if (!text) { sendJson(res, 200, { error: "Could not read any text from that file." }); return; }
        sendJson(res, 200, { text, filename: filePart.filename, chars: text.length });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Automation Hub · docs-as-code — fetch a requirement doc from Git ──
    // The requirement document lives in version control; the platform pulls
    // it by URL (github.com blob links are rewritten to raw), converts .docx
    // to table-preserving markdown, and hands the text to the same
    // generate → dry-run → deploy flow. The URL travels with the deploy as
    // provenance, so the record says WHICH versioned document produced it.
    if (req.method === "POST" && url.pathname === "/api/automation/fetch-doc") {
      if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.2 })) return;
      try {
        const body = await readJsonBody(req);
        let target = String(body.url || "").trim();
        if (!target) { sendJson(res, 200, { error: "url is required" }); return; }
        // github.com "blob" page → raw content URL (keeps the ref/commit).
        const gh = target.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
        if (gh) target = `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${gh[3]}`;
        let u;
        try { u = new URL(target); } catch { sendJson(res, 200, { error: "Not a valid URL." }); return; }
        const allowInsecure = process.env.ALLOW_INSECURE_DOC_URLS === "true";
        if (u.protocol !== "https:" && !allowInsecure) { sendJson(res, 200, { error: "Only https URLs are accepted (set ALLOW_INSECURE_DOC_URLS=true for an internal http Git server)." }); return; }
        if (/^(localhost|127\.|169\.254\.)/.test(u.hostname)) { sendJson(res, 200, { error: "Refusing to fetch from a loopback/link-local address." }); return; }
        const headers = { "User-Agent": "tcs-agentic-ai-doc-fetch" };
        // Private repos: a token in the request is used once and never stored.
        if (body.token) headers.Authorization = /^(Bearer|token|Basic)\s/i.test(body.token) ? body.token : `Bearer ${body.token}`;
        const resp = await fetch(target, { headers, redirect: "follow", signal: AbortSignal.timeout(15000) });
        if (!resp.ok) { sendJson(res, 200, { error: `Fetch failed: HTTP ${resp.status} from ${u.hostname}${resp.status === 404 ? " — check the path and branch, and that the repo is public or a token was provided" : ""}` }); return; }
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length > 5_000_000) { sendJson(res, 200, { error: "Document exceeds 5MB." }); return; }
        let text;
        const isDocx = /\.docx$/i.test(u.pathname) || (resp.headers.get("content-type") || "").includes("officedocument.wordprocessingml");
        if (isDocx) {
          const parsed = await parseDocx(buf);
          text = sectionsToMarkdown(parsed) || parsed.rawText || "";
        } else {
          text = buf.toString("utf8");
        }
        text = (text || "").trim().slice(0, 60000);
        if (!text) { sendJson(res, 200, { error: "The fetched document contained no readable text." }); return; }
        sendJson(res, 200, { text, chars: text.length, format: isDocx ? "docx" : "text", source: { url: target, fetchedAt: new Date().toISOString() } });
      } catch (err) {
        sendJson(res, 200, { error: "Fetch failed: " + (err.cause?.code || err.message) });
      }
      return;
    }

    // ── Automation Hub · SOP Agent — generate manifests from a requirement ──
    if (req.method === "POST" && url.pathname === "/api/automation/generate-manifest") {
      if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
      try { await handleGenerateManifestAPI(req, res); }
      catch (e) { if (!res.headersSent) sendJson(res, 500, { error: e.message }); }
      if (!res.headersSent) sendJson(res, 200, { error: "Manifest generation unavailable." });
      return;
    }

    // ── Automation Hub · SOP Agent — deploy manifests to a chosen cluster ──
    if (req.method === "POST" && url.pathname === "/api/automation/deploy") {
      if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
      try {
        const body = await readJsonBody(req);
        // Prefer edited YAML if the user tweaked it in the UI; fall back to the
        // structured manifest objects from generation. The SAME helper the gate
        // uses — a parsing difference between the two would produce a digest
        // mismatch on manifests nobody touched.
        const parsed = manifestsFromBody(body);
        if (parsed.error) { sendJson(res, 200, { error: "The edited YAML could not be parsed: " + parsed.error.replace(/^YAML could not be parsed: /, "") }); return; }
        const manifests = parsed.list;
        const dryRun = body.dryRun !== false;
        const nsDefault = body.namespace || "";
        if (manifests.length === 0) { sendJson(res, 200, { error: "No manifests to deploy." }); return; }
        // Does the gate record the caller is carrying actually cover THESE
        // manifests? Re-digest what is about to be applied and compare. The
        // deploy is not blocked on a mismatch — a human may legitimately edit
        // after checking — but the record of the deploy says so, permanently.
        // This is computed BEFORE apply mutates metadata.namespace below.
        const gateCoverage = gateCoversManifests(body.gate || null, manifests);
        // Apply in a dependency-safe order: namespace → policy/rbac/config → workloads → exposure.
        const ordered = manifests
          .map((m, i) => ({ m, i }))
          .sort((a, b) => deployApplyRank(a.m.kind) - deployApplyRank(b.m.kind) || a.i - b.i)
          .map((x) => x.m);
        const result = await withClusterContext(url, async () => {
          // Server-side apply throughout: create-or-update in one call, classified
          // created / configured / unchanged the way `kubectl apply` reports it.
          // The old POST-then-merge-patch fallback silently kept dropped fields,
          // and its dry-run reported AlreadyExists failures on every re-deploy.
          const applied = [], failed = [];
          const nss = [...new Set(manifests.map(m => (m.kind || "").toLowerCase() === "namespace" ? m.metadata?.name : (m.metadata?.namespace || nsDefault)).filter(Boolean))];
          // Ensure target namespaces exist. On a REAL deploy, only implicit
          // ones — an explicit Namespace manifest is applied first below
          // (rank 0), and pre-creating it would make SSA classify it as
          // pre-existing, so rollback would wrongly refuse to remove it.
          // On a DRY-RUN, all of them, for real: the API server 404s a
          // namespaced resource whose namespace does not exist BEFORE
          // admission ever runs, so nothing can be server-validated into a
          // namespace that is still hypothetical. An empty namespace is
          // exactly what deploy would create anyway — it is the price of a
          // dry-run that actually validates.
          const explicitNss = new Set(manifests.filter((m) => (m.kind || "").toLowerCase() === "namespace").map((m) => m.metadata?.name));
          const nsPrepared = [];
          for (const ns of nss) {
            if (!dryRun && explicitNss.has(ns)) continue;
            try {
              await ocpPost(`/api/v1/namespaces`, { apiVersion: "v1", kind: "Namespace", metadata: { name: ns } });
              if (dryRun) nsPrepared.push(ns);
            } catch { /* exists */ }
          }
          for (const m of ordered) {
            const kind = (m.kind || "").toLowerCase();
            // Force the apiVersion to match the path we're applying to (e.g. an
            // LLM emitting autoscaling/v2beta2 HPA against /apis/autoscaling/v2).
            const canonical = deployKindApiVersion(m.kind);
            if (canonical) m.apiVersion = canonical;
            let path;
            if (kind === "namespace") {
              path = "/api/v1/namespaces";           // cluster-scoped
            } else {
              const ns = (m.metadata && (m.metadata.namespace || nsDefault)) || nsDefault;
              if (m.metadata) m.metadata.namespace = ns;
              path = deployKindPath(m.kind, ns);
            }
            if (!path) { failed.push({ kind: m.kind, name: m.metadata?.name, error: "unsupported kind" }); continue; }
            try {
              const { action } = await applyResource(path, m, { dryRun });
              applied.push({ kind: m.kind, name: m.metadata?.name, namespace: kind === "namespace" ? null : m.metadata?.namespace, action });
            } catch (e) {
              failed.push({ kind: m.kind, name: m.metadata?.name, error: e.message });
            }
          }
          return {
            dryRun, applied, failed, namespaces: nss,
            ...(nsPrepared.length ? {
              namespacesPrepared: nsPrepared,
              note: `Namespace ${nsPrepared.join(", ")} was created (empty) so the server could validate the remaining resources — a dry-run cannot validate into a namespace that does not exist. Deploy will adopt it as-is.`,
            } : {}),
          };
        });
        if (result === null) { sendJson(res, 200, { error: "Selected cluster is not reachable for deployment." }); return; }
        // Reported on the dry-run too — that is precisely when a user wants to
        // learn their edits are no longer covered by the checks that passed.
        result.gateCoverage = gateCoverage;

        // Real deploys leave a durable record: history that survives a pod
        // restart, a change-timeline event, and (best-effort) a ServiceNow CR.
        if (!result.dryRun && result.applied.length > 0) {
          const clusterId = url.searchParams.get("cluster") || "local";
          const nsMain = result.namespaces[0] || nsDefault || null;
          const deployId = `docdep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
          result.deployId = deployId;
          const rec = {
            id: deployId, cluster: clusterId, namespace: nsMain,
            appName: nsMain, status: result.failed.length ? "partial" : "applied",
            applied: result.applied, failed: result.failed,
            requestedBy: req.user?.name || "anonymous",
            // docs-as-code provenance: which versioned document produced this.
            sourceUrl: typeof body.sourceUrl === "string" && body.sourceUrl ? body.sourceUrl.slice(0, 2000) : null,
            // The evidence pack: what was checked, under which standard, and
            // whether that check covers what was actually applied.
            gate: body.gate || null,
            gateCoverage,
            gateSignature: body.gate ? verifyGateRecord(body.gate) : null,
          };
          await recordDeployment(rec).catch(() => {});
          recordChangeEvent({
            source: "deployment", eventType: "doc_deploy_applied",
            namespace: nsMain, resourceKind: "Application", resourceName: nsMain,
            title: `Automation Hub deploy to ${clusterId}/${nsMain}: ${result.applied.length} object(s)${gateCoverage.covered ? "" : " — NOT covered by a pre-deploy gate"}`,
            details: {
              deployId, applied: result.applied, failed: result.failed,
              gate: gateCoverage.covered
                ? { covered: true, policy: body.gate?.policy, grade: body.gate?.compliance?.grade, pass: body.gate?.compliance?.pass, digest: gateCoverage.deployedDigest }
                : { covered: false, reason: gateCoverage.reason, message: gateCoverage.message },
            },
            severity: result.failed.length || !gateCoverage.covered ? "warning" : "info",
          }).catch(() => {});
          // Change record: don't hold the response hostage to a slow ITSM —
          // wait briefly, then let it land in the stored record instead.
          const crPromise = (async () => {
            try {
              const { createChangeRequest } = await import("./utils/servicenow-client.js");
              const cr = await createChangeRequest({
                shortDescription: `Automation Hub deploy: ${nsMain} on ${clusterId} (${result.applied.length} objects)`,
                description: result.applied.map((a) => ` - ${a.action.padEnd(10)} ${a.kind}/${a.name}`).join("\n"),
                type: "normal", category: "Software", risk: "low",
                implementationPlan: `Server-side apply of ${result.applied.length} manifests to namespace ${nsMain}.\n\nPre-deploy gate: ${
                  gateCoverage.covered
                    ? `${body.gate?.policy?.name || "policy"} ${body.gate?.policy?.version || ""} — grade ${body.gate?.compliance?.grade}, ${body.gate?.compliance?.passed}/${(body.gate?.compliance?.passed || 0) + (body.gate?.compliance?.failed || 0)} controls passed, verdict ${body.gate?.compliance?.pass ? "PASS" : "FAIL"}. Evidence record ${body.gate?.signature?.signed ? "signed" : "digested"} ${String(body.gate?.signature?.value || "").slice(0, 16)}…, manifest digest ${String(gateCoverage.deployedDigest || "").slice(0, 16)}….`.trim()
                    : gateCoverage.message
                }`,
                backoutPlan: `Delete the created resources recorded under deployment ${deployId} (POST /api/automation/deployments/rollback).`,
                testPlan: `POST /api/automation/verify {"namespace":"${nsMain}"} — rollout, stability, service wiring and route access must all pass.`,
              });
              const number = cr?.number || cr?.result?.number || null;
              if (number) await updateDeployment(deployId, { changeRequestNumber: number }).catch(() => {});
              return number;
            } catch { return null; }
          })();
          result.changeRequest = await Promise.race([crPromise, new Promise((r) => setTimeout(() => r(null), 6000))]);
        }
        sendJson(res, 200, result);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── App Deployment Agent · production verification pyramid ──
    // Rollout completion (kubectl rollout status semantics) → workload
    // stability → Service/endpoint wiring → an HTTP probe of every Route.
    // The last level is the user's acceptance test: the URL they will open.
    if (req.method === "POST" && url.pathname === "/api/automation/verify") {
      if (enforceRateLimit(req, res, { burst: 8, refillPerSec: 0.3 })) return;
      try {
        const body = await readJsonBody(req);
        const ns = body.namespace;
        if (!ns) { sendJson(res, 200, { error: "namespace is required" }); return; }
        const out = await withClusterContext(url, async () => verifyNamespace(ns));
        if (out === null) { sendJson(res, 200, { error: "Selected cluster is not reachable." }); return; }
        if (body.deployId) {
          await updateDeployment(body.deployId, {
            verification: { passed: out.passed, at: out.verifiedAt, access: out.access },
            status: out.passed ? "verified" : "verification_failed",
          }).catch(() => {});
        }
        sendJson(res, 200, out);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── App Deployment Agent · deployment history (survives pod restarts) ──
    if (req.method === "GET" && url.pathname === "/api/automation/deployments") {
      try {
        const limit = Math.min(parseInt(url.searchParams.get("limit") || "30", 10), 100);
        const cluster = url.searchParams.get("cluster") || undefined;
        sendJson(res, 200, { deployments: await listDeploymentRecords({ cluster, limit }) });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── App Deployment Agent · rollback a recorded deployment ──
    // Deletes ONLY what that deployment CREATED, in reverse dependency order.
    // Resources it merely updated, and any pre-existing namespace, are left
    // alone — a rollback must never take out workloads it didn't put there.
    if (req.method === "POST" && url.pathname === "/api/automation/deployments/rollback") {
      if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.1 })) return;
      try {
        const body = await readJsonBody(req);
        const rec = body.deployId ? await getDeploymentRecord(body.deployId) : null;
        if (!rec) { sendJson(res, 200, { error: "Deployment not found: " + (body.deployId || "(missing deployId)") }); return; }
        const created = (rec.applied || []).filter((a) => a.action === "created");
        const skipped = (rec.applied || []).filter((a) => a.action !== "created").length;
        const out = await withClusterContext(url, async () => {
          const deleted = [], failed = [];
          const reversed = [...created].sort((a, b) => deployApplyRank(b.kind) - deployApplyRank(a.kind));
          for (const r of reversed) {
            const kind = (r.kind || "").toLowerCase();
            const path = kind === "namespace"
              ? `/api/v1/namespaces/${r.name}`
              : (deployKindPath(r.kind, r.namespace || rec.namespace) ? `${deployKindPath(r.kind, r.namespace || rec.namespace)}/${r.name}` : null);
            if (!path) { failed.push({ ...r, error: "unsupported kind" }); continue; }
            try { await ocpFetch(path, { method: "DELETE" }); deleted.push(`${r.kind}/${r.name}`); }
            catch (e) { if (!/404|NotFound/i.test(e.message || "")) failed.push({ ...r, error: e.message }); else deleted.push(`${r.kind}/${r.name} (already gone)`); }
          }
          return { deleted, failed, skippedUpdated: skipped };
        });
        if (out === null) { sendJson(res, 200, { error: "Selected cluster is not reachable." }); return; }
        await updateDeployment(rec.id, { status: out.failed.length ? "rollback_partial" : "rolled_back", rollback: out }).catch(() => {});
        recordChangeEvent({
          source: "deployment", eventType: "doc_deploy_rollback",
          namespace: rec.namespace, resourceKind: "Application", resourceName: rec.namespace,
          title: `Automation Hub rollback ${rec.id}: ${out.deleted.length} deleted, ${skipped} updated object(s) left in place`,
          details: out, severity: "warning",
        }).catch(() => {});
        sendJson(res, 200, { ...out, deployId: rec.id });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── App Deployment Agent · shift-left CIS check on GENERATED manifests ──
    // Static Pod Security / CIS evaluation of the manifest YAML before deploy.
    // No cluster needed — inspects the manifests themselves.
    if (req.method === "POST" && url.pathname === "/api/automation/cis-check") {
      if (enforceRateLimit(req, res, { burst: 8, refillPerSec: 0.2 })) return;
      try {
        const body = await readJsonBody(req);
        const manifests = manifestsFromBody(body);
        if (manifests.error) { sendJson(res, 200, { error: manifests.error }); return; }
        if (manifests.list.length === 0) { sendJson(res, 200, { error: "No manifests to check." }); return; }
        sendJson(res, 200, cisCheckManifests(manifests.list, { profile: body.profile, threshold: body.threshold }));
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── App Deployment Agent · the policy profiles the gate can run under ──
    if (req.method === "GET" && url.pathname === "/api/automation/policy-profiles") {
      sendJson(res, 200, { profiles: listProfiles(), default: resolveProfile(null).id });
      return;
    }

    // ── App Deployment Agent · remediate the findings, return a reviewable diff ──
    // Changes nothing on any cluster and writes nothing: the response is patched
    // YAML plus a unified diff, for a human to read and apply.
    if (req.method === "POST" && url.pathname === "/api/automation/remediate") {
      if (enforceRateLimit(req, res, { burst: 8, refillPerSec: 0.2 })) return;
      try {
        const body = await readJsonBody(req);
        const manifests = manifestsFromBody(body);
        if (manifests.error) { sendJson(res, 200, { error: manifests.error }); return; }
        if (manifests.list.length === 0) { sendJson(res, 200, { error: "No manifests to remediate." }); return; }
        const out = remediateManifests(manifests.list, { profile: body.profile, namespace: body.namespace });
        // Prove the remediation closed what it claims to close, by re-running the
        // same gate on the patched set and returning both verdicts.
        const before = cisCheckManifests(manifests.list, { profile: body.profile, threshold: body.threshold });
        const after = cisCheckManifests(out.manifests, { profile: body.profile, threshold: body.threshold });
        sendJson(res, 200, {
          ...out,
          before: { grade: before.summary.grade, passed: before.summary.passed, failed: before.summary.failed, pass: before.verdict?.pass },
          after: { grade: after.summary.grade, passed: after.summary.passed, failed: after.summary.failed, pass: after.verdict?.pass },
          stillFailing: after.controls.filter((c) => c.status === "FAIL").map((c) => ({ id: c.id, title: c.title, offenders: c.offenders })),
        });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── App Deployment Agent · admission parity with the TARGET namespace ──
    // The static gate cannot see Pod Security labels, the SCC UID range, a
    // ResourceQuota or a LimitRange. This is where "passed every check and then
    // the deploy failed" comes from, so it is checked separately and honestly:
    // a namespace that could not be read is reported as unread.
    if (req.method === "POST" && url.pathname === "/api/automation/admission-check") {
      if (enforceRateLimit(req, res, { burst: 8, refillPerSec: 0.2 })) return;
      try {
        const body = await readJsonBody(req);
        const manifests = manifestsFromBody(body);
        if (manifests.error) { sendJson(res, 200, { error: manifests.error }); return; }
        if (manifests.list.length === 0) { sendJson(res, 200, { error: "No manifests to check." }); return; }
        let out = await withClusterContext(url, async () => checkAdmissionParity(manifests.list, { namespace: body.namespace }));
        if (out === null) {
          out = {
            namespace: body.namespace || null, namespaceState: "unread",
            psa: { read: false }, uidRange: null, quotas: null, limitRanges: null, findings: [],
            verdict: { status: "unknown", summary: "The selected cluster is not reachable, so what its admission controllers would do cannot be read. This is unknown, not a pass.", critical: 0, warning: 0 },
          };
        }
        sendJson(res, 200, out);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── App Deployment Agent · seal the gate result into an evidence record ──
    // Digests the manifests, records profile + version + per-control result, and
    // signs it when GATE_SIGNING_KEY is configured. The deploy route re-digests
    // what it applies and records whether this record covers it.
    if (req.method === "POST" && url.pathname === "/api/automation/gate-record") {
      if (enforceRateLimit(req, res, { burst: 8, refillPerSec: 0.2 })) return;
      try {
        const body = await readJsonBody(req);
        const manifests = manifestsFromBody(body);
        if (manifests.error) { sendJson(res, 200, { error: manifests.error }); return; }
        if (manifests.list.length === 0) { sendJson(res, 200, { error: "No manifests to record." }); return; }
        const record = buildGateRecord({
          manifests: manifests.list,
          cis: body.cis || null,
          images: body.images || null,
          admission: body.admission || null,
          remediation: body.remediation || null,
          user: req.user?.name || "anonymous",
          cluster: url.searchParams.get("cluster") || "local",
          namespace: body.namespace || null,
        });
        sendJson(res, 200, { record, verification: verifyGateRecord(record) });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── App Deployment Agent · shift-left image scan on GENERATED manifests ──
    // Image hygiene on every referenced image, optionally enriched with real
    // CVE counts from the selected cluster's Trivy Operator reports.
    if (req.method === "POST" && url.pathname === "/api/automation/image-scan") {
      if (enforceRateLimit(req, res, { burst: 8, refillPerSec: 0.2 })) return;
      try {
        const body = await readJsonBody(req);
        const parsed = manifestsFromBody(body);
        if (parsed.error) { sendJson(res, 200, { error: parsed.error }); return; }
        const manifests = parsed.list;
        if (manifests.length === 0) { sendJson(res, 200, { error: "No manifests to scan." }); return; }
        // Enrich against the chosen cluster's Trivy reports when reachable;
        // fall back to hygiene-only if the cluster context isn't available.
        let out = await withClusterContext(url, async () => scanManifestImages(manifests, { enrich: true }));
        if (out === null) out = await scanManifestImages(manifests, { enrich: false });
        sendJson(res, 200, out);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── App Deployment Agent · live pod status (terminal-style watch) ──
    // kubectl-like rows (NAME READY STATUS RESTARTS AGE) for the deployed
    // namespace + workload rollout + route URLs. Polled by the console after
    // a real deploy so the user watches the app come up without any CLI.
    if (req.method === "GET" && url.pathname === "/api/automation/app-status") {
      try {
        const ns = url.searchParams.get("namespace");
        if (!ns) { sendJson(res, 200, { error: "namespace query param is required" }); return; }
        const out = await withClusterContext(url, async () => {
          const safe = async (p) => { try { return await ocpGet(p); } catch { return { items: [] }; } };
          const [pods, deps, stss, dss, routes] = await Promise.all([
            safe(`/api/v1/namespaces/${ns}/pods`),
            safe(`/apis/apps/v1/namespaces/${ns}/deployments`),
            safe(`/apis/apps/v1/namespaces/${ns}/statefulsets`),
            safe(`/apis/apps/v1/namespaces/${ns}/daemonsets`),
            safe(`/apis/route.openshift.io/v1/namespaces/${ns}/routes`),
          ]);
          const age = (ts) => {
            if (!ts) return "—";
            const s = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
            if (s < 60) return s + "s";
            if (s < 3600) return Math.floor(s / 60) + "m";
            if (s < 86400) return Math.floor(s / 3600) + "h";
            return Math.floor(s / 86400) + "d";
          };
          const podRows = (pods.items || []).map((p) => {
            const spec = p.spec || {}, st = p.status || {};
            const cs = st.containerStatuses || [];
            const ics = st.initContainerStatuses || [];
            const total = (spec.containers || []).length;
            const readyN = cs.filter((c) => c.ready).length;
            const restarts = [...cs, ...ics].reduce((s, c) => s + (c.restartCount || 0), 0);
            // kubectl-style STATUS: Terminating > Init:* > waiting reason > Completed > terminated error > phase
            let status = st.phase || "Unknown";
            if (p.metadata?.deletionTimestamp) status = "Terminating";
            else {
              const initTotal = (spec.initContainers || []).length;
              const initDone = ics.filter((c) => c.state?.terminated?.exitCode === 0).length;
              const initWait = ics.find((c) => c.state?.waiting?.reason && c.state.waiting.reason !== "PodInitializing");
              if (initTotal > 0 && initDone < initTotal) status = initWait ? `Init:${initWait.state.waiting.reason}` : `Init:${initDone}/${initTotal}`;
              else {
                const w = cs.find((c) => c.state?.waiting?.reason);
                if (w) status = w.state.waiting.reason;
                else if (st.phase === "Succeeded") status = "Completed";
                else {
                  const t = cs.find((c) => c.state?.terminated?.reason && c.state.terminated.exitCode !== 0);
                  if (t) status = t.state.terminated.reason;
                }
              }
            }
            return { name: p.metadata?.name || "?", ready: `${readyN}/${total}`, status, restarts, age: age(p.metadata?.creationTimestamp) };
          }).sort((a, b) => a.name.localeCompare(b.name));
          const wl = [];
          for (const d of (deps.items || [])) wl.push({ kind: "deployment", name: d.metadata?.name, ready: d.status?.readyReplicas || 0, desired: d.spec?.replicas ?? 0 });
          for (const s2 of (stss.items || [])) wl.push({ kind: "statefulset", name: s2.metadata?.name, ready: s2.status?.readyReplicas || 0, desired: s2.spec?.replicas ?? 0 });
          for (const d of (dss.items || [])) wl.push({ kind: "daemonset", name: d.metadata?.name, ready: d.status?.numberReady || 0, desired: d.status?.desiredNumberScheduled ?? 0 });
          const BAD = /BackOff|Err|Error|Failed|OOM|Invalid|CreateContainer|Unschedulable/;
          const active = podRows.filter((r) => r.status !== "Completed" && r.status !== "Terminating");
          const fullyReady = (r) => { const [a, b] = r.ready.split("/").map(Number); return a === b && b > 0; };
          const allReady = wl.length > 0
            && wl.every((w) => w.ready >= w.desired)
            && active.length > 0
            && active.every((r) => r.status === "Running" && fullyReady(r))
            && !active.some((r) => BAD.test(r.status));
          return {
            namespace: ns, timestamp: new Date().toISOString(),
            pods: podRows, workloads: wl,
            routes: (routes.items || []).map((r) => ({ name: r.metadata?.name, host: r.spec?.host, tls: !!r.spec?.tls })),
            allReady,
            failing: active.filter((r) => BAD.test(r.status)).length,
          };
        });
        if (out === null) { sendJson(res, 200, { error: "Selected cluster is not reachable." }); return; }
        sendJson(res, 200, out);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Automation Hub · ServiceNow Agent — list platform incidents ──
    if (req.method === "GET" && url.pathname === "/api/servicenow/incidents") {
      try {
        const limit = Math.min(parseInt(url.searchParams.get("limit") || "25", 10), 100);
        // scope=platform (default) → only incidents THIS platform raised (caller
        // is the integration user). scope=all → every open incident.
        const scope = (url.searchParams.get("scope") || "platform").toLowerCase();
        let incidents = [], source = "servicenow", note = null, scopeApplied = scope;
        try {
          // OPEN only: active AND not Resolved(6)/Closed(7)/Cancelled(8).
          let query = "active=true^stateNOT IN6,7,8";
          if (scope === "platform") {
            let callerSysId = "";
            try { callerSysId = await snowResolveCallerSysId(); } catch { callerSysId = ""; }
            if (callerSysId) query += `^caller_id=${callerSysId}`;
            else scopeApplied = "all"; // couldn't resolve integration user → fall back
          }
          query += "^ORDERBYDESCsys_created_on";
          const recsRaw = await snowQueryRecords("incident", query, limit);
          // ServiceNow Table API returns { result: [...] }; be tolerant of either shape.
          const recs = Array.isArray(recsRaw) ? recsRaw : (recsRaw?.result || []);
          const STATE_LABEL = { "1": "New", "2": "In Progress", "3": "On Hold", "6": "Resolved", "7": "Closed", "8": "Cancelled" };
          const grab = (r, s) => { const m = `${r.short_description || ""} ${r.description || ""} ${r.work_notes || ""} ${r.comments || ""}`.match(s); return m ? m[1].trim() : null; };
          // Deterministic dedup fingerprint: normalized summary (digits/uuids
          // stripped) + namespace + resource. Same fingerprint ⇒ same issue.
          const fp = (r, ns, resource) => {
            const s = String(r.short_description || "").toLowerCase()
              .replace(/[0-9a-f]{6,}/g, "#").replace(/\d+/g, "#").replace(/[^a-z#]+/g, " ").trim();
            return `${s}|${ns || ""}|${resource || ""}`;
          };
          incidents = recs.map(r => {
            const ns = grab(r, /namespace[:\s]+([a-z0-9-]+)/i);
            const resource = grab(r, /(?:pod|deployment|workload)[:\s]+([a-z0-9.\/-]+)/i);
            return {
              sysId: r.sys_id, number: r.number,
              shortDescription: r.short_description || "(no summary)",
              description: (r.description || "").slice(0, 600),
              severity: r.severity || r.urgency || r.priority || "—",
              state: r.state, stateLabel: STATE_LABEL[String(r.state)] || `state ${r.state}`,
              createdOn: r.sys_created_on || r.opened_at,
              cluster: grab(r, /cluster[:\s]+([a-zA-Z0-9._-]+)/i) || grab(r, /"?cluster"?\s*[:=]\s*"?([a-zA-Z0-9._-]+)/i),
              namespace: ns,
              resource,
              fingerprint: fp(r, ns, resource),
            };
          });
        } catch (e) { source = "unavailable"; note = e.message; }
        // Deterministic duplicate grouping (server-side hint; AI does the deep pass).
        const seen = new Map();
        for (const inc of incidents) {
          if (!seen.has(inc.fingerprint)) { seen.set(inc.fingerprint, inc.number); inc.duplicateOf = null; }
          else inc.duplicateOf = seen.get(inc.fingerprint);
        }
        const uniqueCount = seen.size;
        sendJson(res, 200, { source, count: incidents.length, uniqueCount, scope: scopeApplied, openOnly: true, incidents, note });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Automation Hub · ServiceNow Agent — AI correlation, dedup & triage ──
    if (req.method === "POST" && url.pathname === "/api/servicenow/incidents/analyze") {
      if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.1 })) return;
      try { await handleIncidentCorrelationAPI(req, res); }
      catch (e) { if (!res.headersSent) sendJson(res, 500, { error: e.message }); }
      if (!res.headersSent) sendJson(res, 200, { error: "Correlation unavailable." });
      return;
    }

    // ── Automation Hub · ServiceNow Agent — one-click fix + close incident ──
    // Safe, universal remediation: rolling-restart the affected workload on its
    // cluster, then close the incident in ServiceNow. Dry-run by default.
    if (req.method === "POST" && url.pathname === "/api/servicenow/incidents/fix") {
      if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
      try {
        const body = await readJsonBody(req);
        const { sysId, namespace, resource, closeNotes } = body;
        const dryRun = body.dryRun !== false;
        // closeOnly: the issue was validated as already resolved — close the
        // incident(s) in ServiceNow WITHOUT touching the cluster.
        const closeOnly = body.closeOnly === true;
        const podName = String(resource || "").split("/")[0];
        let result;
        if (closeOnly) {
          const action = `Close only — no cluster change (validated ${resource || "workload"} already healthy)`;
          if (dryRun) { sendJson(res, 200, { dryRun: true, closeOnly: true, action, namespace }); return; }
          result = { dryRun: false, closeOnly: true, action, namespace };
        } else {
        if (!namespace || !resource) { sendJson(res, 200, { error: "This incident has no namespace/workload to fix automatically — resolve it manually." }); return; }
        result = await withClusterContext(url, async () => {
          let workloadName = null, kind = "deployment";
          try {
            const pod = await ocpGet(`/api/v1/namespaces/${namespace}/pods/${podName}`);
            const refs = pod.metadata?.ownerReferences || [];
            const rsRef = refs.find(o => o.kind === "ReplicaSet");
            if (rsRef) {
              const rs = await ocpGet(`/apis/apps/v1/namespaces/${namespace}/replicasets/${rsRef.name}`);
              const depRef = (rs.metadata?.ownerReferences || []).find(o => o.kind === "Deployment");
              if (depRef) { workloadName = depRef.name; kind = "deployment"; }
            }
            if (!workloadName) {
              const other = refs.find(o => ["StatefulSet", "DaemonSet"].includes(o.kind));
              if (other) { workloadName = other.name; kind = other.kind.toLowerCase(); }
            }
          } catch (e) { return { error: `Could not resolve the workload for pod ${podName}: ${e.message}` }; }
          if (!workloadName) return { error: `Could not find the owning workload for pod ${podName} — fix manually.` };
          const plural = kind === "statefulset" ? "statefulsets" : kind === "daemonset" ? "daemonsets" : "deployments";
          const path = `/apis/apps/v1/namespaces/${namespace}/${plural}/${workloadName}`;
          const action = `Rolling restart ${kind}/${workloadName} in namespace ${namespace}`;
          if (dryRun) return { dryRun: true, action, workload: `${kind}/${workloadName}`, namespace };
          const patch = { spec: { template: { metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": new Date().toISOString() } } } } };
          await ocpPatch(path, patch, "application/strategic-merge-patch+json");
          return { dryRun: false, action, workload: `${kind}/${workloadName}`, namespace };
        });
        }
        if (result === null) { sendJson(res, 200, { error: "Incident's cluster is not reachable." }); return; }
        if (result.error) { sendJson(res, 200, { error: result.error }); return; }
        let incidentClosed = null;
        // Optionally close correlated duplicates/dependents that this same fix
        // resolves — passed as [{ sysId, number }] from the correlation view.
        const alsoClose = Array.isArray(body.alsoClose) ? body.alsoClose.slice(0, 25) : [];
        const closedRelated = [];
        if (result.dryRun === false && sysId) {
          const noteBase = result.closeOnly
            ? `Closed by TCS Agentic AI — validated already healthy, no change required`
            : `Resolved by TCS Agentic AI — ${result.action}`;
          try {
            const c = await snowResolveIncident(sysId, { closeNotes: closeNotes || noteBase, resolution: null });
            incidentClosed = { success: c?.closed === true, detailsSaved: c?.detailsSaved === true, closeError: c?.closeError || null };
          } catch (e) { incidentClosed = { success: false, error: e.message }; }
          for (const dup of alsoClose) {
            const dupSysId = dup?.sysId; if (!dupSysId || dupSysId === sysId) continue;
            try {
              const c = await snowResolveIncident(dupSysId, { closeNotes: `Resolved by TCS Agentic AI — duplicate/correlated with ${body.primaryNumber || "primary incident"}; fixed via: ${result.action}`, resolution: null });
              closedRelated.push({ number: dup.number || dupSysId, closed: c?.closed === true, detailsSaved: c?.detailsSaved === true });
            } catch (e) { closedRelated.push({ number: dup.number || dupSysId, closed: false, error: e.message }); }
          }
        }
        // Fleet memory: applied fixes become retrievable experience for future RCA.
        if (result.dryRun === false) fleetRemember({
          kind: "incident-fix",
          cluster: url.searchParams.get("cluster") || "local",
          namespace, workload: result.workload || null,
          symptom: (body.symptom || `ServiceNow incident ${body.primaryNumber || sysId || ""}`).slice(0, 300),
          action: result.action,
          outcome: result.closeOnly ? "closed-no-change-needed" : "fix-applied",
        });
        sendJson(res, 200, { ...result, incidentClosed, closedRelated });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Automation Hub · ServiceNow Agent — LIVE pre-flight validation ──
    // Before applying any change, check the CURRENT state of the affected
    // workload on the chosen cluster. An incident may still be open in
    // ServiceNow while the problem has already been resolved. Returns whether
    // the issue is still present and whether to fix or just close.
    if (req.method === "POST" && url.pathname === "/api/servicenow/incidents/validate") {
      if (enforceRateLimit(req, res, { burst: 8, refillPerSec: 0.2 })) return;
      try {
        const body = await readJsonBody(req);
        const { namespace, resource } = body;
        if (!namespace || !resource) { sendJson(res, 200, { error: "No namespace/workload on this incident to validate." }); return; }
        const podName = String(resource).split("/")[0];
        const BAD = /CrashLoopBackOff|ImagePullBackOff|ErrImagePull|InvalidImageName|CreateContainer|RunContainer|CreateContainerConfigError/;
        const evalPods = (pods) => {
          const bad = [];
          let anyUnready = false, maxRestarts = 0, readyRunning = 0;
          for (const p of pods) {
            const phase = p.status?.phase;
            const cs = p.status?.containerStatuses || [];
            for (const c of cs) {
              maxRestarts = Math.max(maxRestarts, c.restartCount || 0);
              const wr = c.state?.waiting?.reason;
              if (wr && BAD.test(wr)) bad.push(wr);
              if (c.ready === false && phase === "Running") anyUnready = true;
              if (c.lastState?.terminated?.reason === "OOMKilled") bad.push("OOMKilled");
            }
            if (phase === "Failed") bad.push("PodFailed");
            if (phase === "Pending" && (p.status?.conditions || []).some(c => c.type === "PodScheduled" && c.status === "False")) bad.push("Unschedulable");
            if (phase === "Running" && cs.length > 0 && cs.every(c => c.ready)) readyRunning++;
          }
          return { badReasons: [...new Set(bad)], anyUnready, maxRestarts, readyRunning, total: pods.length };
        };
        const out = await withClusterContext(url, async () => {
          let pods = [], mode = "exact";
          try {
            const pod = await ocpGet(`/api/v1/namespaces/${namespace}/pods/${podName}`);
            pods = [pod];
          } catch {
            // Exact pod is gone (replaced/deleted) — inspect current siblings.
            mode = "siblings";
            const seg = podName.split("-");
            const prefix = seg.length >= 3 ? seg.slice(0, -2).join("-") : seg.slice(0, -1).join("-");
            try {
              const list = await ocpGet(`/api/v1/namespaces/${namespace}/pods`);
              pods = (list.items || []).filter(p => (p.metadata?.name || "").startsWith(prefix ? prefix + "-" : podName));
            } catch { pods = []; }
          }
          if (pods.length === 0) {
            return { state: "gone", stillAffected: false, recommendation: "close",
              evidence: [`No pods matching "${podName}" are running in ${namespace}.`, "The workload was replaced or removed — there is nothing to restart."],
              summary: "The affected pod no longer exists and no replacement is failing. The problem appears already resolved — safe to close without any change.", checkedPods: 0 };
          }
          const e = evalPods(pods);
          const stillAffected = e.badReasons.length > 0 || e.anyUnready;
          const evidence = [];
          evidence.push(`${e.readyRunning}/${e.total} pod(s) Running & Ready${mode === "siblings" ? " (original pod was replaced)" : ""}.`);
          if (e.maxRestarts > 0) evidence.push(`Max restart count: ${e.maxRestarts}.`);
          if (e.badReasons.length) evidence.push(`Active failure signals: ${e.badReasons.join(", ")}.`);
          return {
            state: stillAffected ? "unhealthy" : (e.maxRestarts > 5 ? "recovered" : "healthy"),
            stillAffected,
            recommendation: stillAffected ? "fix" : "close",
            evidence,
            summary: stillAffected
              ? `The workload is STILL failing (${e.badReasons.join(", ") || "not ready"}). Applying the fix is recommended.`
              : `The workload is currently healthy (${e.readyRunning}/${e.total} ready)${e.maxRestarts > 5 ? " and has stabilised after earlier restarts" : ""}. The incident looks already resolved — you can close it without changes.`,
            checkedPods: e.total,
          };
        });
        if (out === null) { sendJson(res, 200, { error: "The selected cluster is not reachable for validation." }); return; }
        sendJson(res, 200, { namespace, resource, ...out });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // Agentic AI impact analysis for a CIS control — /api/compliance/impact-analysis (POST)
    if (req.method === "POST" && url.pathname === "/api/compliance/impact-analysis") {
      if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.15 })) return;
      try { await withClusterContext(url, async () => { await handleComplianceImpactAPI(req, res); }); }
      catch (e) { if (!res.headersSent) sendJson(res, 500, { error: e.message }); }
      if (!res.headersSent) sendJson(res, 200, { error: "Impact analysis unavailable for the selected cluster context." });
      return;
    }

    // AI per-image remediation — /api/ai/image-remediation (POST)
    if (req.method === "POST" && url.pathname === "/api/ai/image-remediation") {
      if (enforceRateLimit(req, res, { burst: 8, refillPerSec: 0.2 })) return;
      try { await withClusterContext(url, async () => { await handleImageRemediationAPI(req, res); }); }
      catch (e) { if (!res.headersSent) sendJson(res, 500, { error: e.message }); }
      if (!res.headersSent) sendJson(res, 200, { error: "Remediation unavailable for the selected cluster context." });
      return;
    }

    // End-to-end image remediation (dry-run / apply + ServiceNow CR) — POST
    if (req.method === "POST" && url.pathname === "/api/security/remediate-image") {
      if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.15 })) return;
      try { await withClusterContext(url, async () => { await handleImageRemediateAPI(req, res); }); }
      catch (e) { if (!res.headersSent) sendJson(res, 500, { error: e.message }); }
      if (!res.headersSent) sendJson(res, 200, { error: "Remediation unavailable for the selected cluster context." });
      return;
    }

    // AI resource optimization analysis — /api/ai/optimization-analysis (POST)
    if (req.method === "POST" && url.pathname === "/api/ai/optimization-analysis") {
      if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
      try { await withClusterContext(url, async () => { await handleOptimizationAnalysisAPI(req, res); }); }
      catch (e) { if (!res.headersSent) sendJson(res, 500, { error: e.message }); }
      if (!res.headersSent) sendJson(res, 200, { findings: [], error: "Optimization analysis unavailable for the selected cluster context." });
      return;
    }

    // SSE live cluster stream — /api/live-stream (GET)
    if (req.method === "GET" && url.pathname === "/api/live-stream") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "Access-Control-Allow-Origin": "*",
      });
      res.write("data: {\"type\":\"connected\"}\n\n");

      let closed = false;
      req.on("close", () => { closed = true; });

      const sendEvent = (type, payload) => {
        if (closed) return;
        try { res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`); } catch { closed = true; }
      };

      const gather = async () => {
        if (closed) return;
        try {
          const [podsResp, nodesResp, eventsResp, opsResp] = await Promise.all([
            ocpGet("/api/v1/pods").catch(() => ({ items: [] })),
            ocpGet("/api/v1/nodes").catch(() => ({ items: [] })),
            ocpGet("/api/v1/events?limit=100&fieldSelector=type!=Normal").catch(() => ({ items: [] })),
            ocpGet("/apis/config.openshift.io/v1/clusteroperators").catch(() => ({ items: [] })),
          ]);

          // Problem pods
          const problemPods = (podsResp.items || []).filter(p => {
            const phase = p.status?.phase;
            if (phase === "Failed" || phase === "Pending") return true;
            return (p.status?.containerStatuses || []).some(c =>
              c.state?.waiting?.reason === "CrashLoopBackOff" ||
              c.state?.waiting?.reason === "OOMKilled" ||
              c.state?.waiting?.reason === "ImagePullBackOff" ||
              c.state?.waiting?.reason === "ErrImagePull" ||
              c.state?.terminated?.reason === "OOMKilled" ||
              (c.restartCount || 0) > 10
            );
          }).slice(0, 50).map(p => ({
            name: p.metadata?.name,
            namespace: p.metadata?.namespace,
            phase: p.status?.phase,
            node: p.spec?.nodeName,
            containers: (p.status?.containerStatuses || []).map(c => ({
              name: c.name, ready: c.ready, restarts: c.restartCount || 0,
              state: Object.keys(c.state || {})[0] || "unknown",
              reason: c.state?.waiting?.reason || c.state?.terminated?.reason || null,
            })),
          }));

          // Nodes
          const nodes = (nodesResp.items || []).map(n => {
            const conds = {};
            (n.status?.conditions || []).forEach(c => { conds[c.type] = c.status; });
            return {
              name: n.metadata?.name,
              ready: conds.Ready === "True",
              memoryPressure: conds.MemoryPressure === "True",
              diskPressure: conds.DiskPressure === "True",
              pidPressure: conds.PIDPressure === "True",
              cpu: n.status?.capacity?.cpu,
              memory: n.status?.capacity?.memory,
            };
          });

          // Recent warning events
          const events = (eventsResp.items || []).slice(-30).map(e => ({
            reason: e.reason,
            message: (e.message || "").substring(0, 150),
            namespace: e.metadata?.namespace,
            object: (e.involvedObject?.kind || "") + "/" + (e.involvedObject?.name || ""),
            count: e.count || 1,
            lastSeen: e.lastTimestamp || e.eventTime,
          }));

          // Operators
          const operators = (opsResp.items || []).map(op => {
            const conds = (op.status?.conditions || []).reduce((a, c) => { a[c.type] = { status: c.status, message: c.message || "" }; return a; }, {});
            return {
              name: op.metadata?.name,
              degraded: conds.Degraded?.status === "True",
              available: conds.Available?.status === "True",
              progressing: conds.Progressing?.status === "True",
              message: conds.Degraded?.status === "True" ? (conds.Degraded.message || "").substring(0, 150) : "",
            };
          });

          const totalPods = (podsResp.items || []).length;
          const runningPods = (podsResp.items || []).filter(p => p.status?.phase === "Running").length;

          const clusterStatePayload = {
            ts: Date.now(),
            summary: {
              totalPods, runningPods, problemPods: problemPods.length,
              totalNodes: nodes.length, readyNodes: nodes.filter(n => n.ready).length,
              degradedOps: operators.filter(o => o.degraded).length,
              totalOps: operators.length,
              warningEvents: events.length,
            },
            problemPods,
            nodes,
            events,
            operators: operators.filter(o => o.degraded || o.progressing || !o.available),
          };
          _liveState = clusterStatePayload;
          sendEvent("cluster-state", clusterStatePayload);
        } catch (err) {
          sendEvent("error", { message: err.message });
        }
      };

      await gather();
      const interval = setInterval(gather, 15000);
      req.on("close", () => clearInterval(interval));
      return;
    }

    // CR tracking — /api/cr
    if (url.pathname === "/api/cr" || url.pathname.startsWith("/api/cr/")) {
      await handleCRTrackingAPI(url, req, res);
      return;
    }

    // Persistent chat history — /api/chats (DB-backed if Postgres configured)
    if (url.pathname === "/api/chats" || url.pathname.startsWith("/api/chats/")) {
      await handleChatHistoryAPI(url, req, res);
      return;
    }

    // Action approval workflow — /api/actions
    if (url.pathname === "/api/actions" || url.pathname.startsWith("/api/actions/")) {
      await handleActionsAPI(url, req, res);
      return;
    }

    // Prometheus metrics endpoint
    if (req.method === "GET" && url.pathname === "/metrics") {
      handleMetricsRequest(res);
      return;
    }

    // POST /api/feedback — thumbs up/down on assistant messages
    if (req.method === "POST" && url.pathname === "/api/feedback") {
      try {
        const body = await readJsonBody(req);
        const { conversationId, messageId, rating, comment } = body;
        if (rating == null) return sendJson(res, 400, { error: "Missing rating" });
        const r = await dbQuery(
          "INSERT INTO message_feedback (conversation_id, message_id, rating, comment) VALUES ($1, $2, $3, $4) RETURNING id",
          [conversationId || null, messageId || null, rating, comment || null]
        );
        return sendJson(res, 201, { id: r?.rows?.[0]?.id || null });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // GET /api/audit — executed + pending actions + query analytics
    if (req.method === "GET" && url.pathname === "/api/audit") {
      try {
        const limit = Math.min(parseInt(url.searchParams.get("limit") || "50", 10), 200);
        const auditCluster = url.searchParams.get("cluster") || null;
        const filterCluster = auditCluster && auditCluster !== "all";
        const cWhere = filterCluster ? " WHERE cluster = $2" : "";
        const cParams = filterCluster ? [limit, auditCluster] : [limit];
        const [executed, pending, queries, queryStats] = await Promise.all([
          dbQuery(
            `SELECT id, action, target, namespace, success, cluster, created_at FROM executed_actions${cWhere} ORDER BY id DESC LIMIT $1`,
            cParams
          ),
          dbQuery(
            "SELECT id, action, resource_type, resource_name, namespace, status, created_at FROM pending_actions ORDER BY created_at DESC LIMIT $1",
            [limit]
          ),
          dbQuery(
            `SELECT id, query, intents, cache_hit, duration_ms, cluster, created_at FROM query_log${cWhere} ORDER BY created_at DESC LIMIT $1`,
            cParams
          ),
          dbQuery(
            filterCluster
              ? `SELECT COUNT(*)::int AS total_queries, COUNT(*) FILTER (WHERE cache_hit)::int AS cache_hits, ROUND(AVG(duration_ms))::int AS avg_duration_ms FROM query_log WHERE cluster = $1`
              : `SELECT COUNT(*)::int AS total_queries, COUNT(*) FILTER (WHERE cache_hit)::int AS cache_hits, ROUND(AVG(duration_ms))::int AS avg_duration_ms FROM query_log`,
            filterCluster ? [auditCluster] : []
          ),
        ]);
        const stats = queryStats?.rows?.[0] || {};
        return sendJson(res, 200, {
          executed: executed?.rows || [],
          pending: pending?.rows || [],
          queries: queries?.rows || [],
          queryStats: {
            totalQueries: stats.total_queries || 0,
            cacheHits: stats.cache_hits || 0,
            avgDurationMs: stats.avg_duration_ms || 0,
          },
        });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // GET /api/health-report — latest scheduled health check
    if (req.method === "GET" && url.pathname === "/api/health-report") {
      try {
        const report = await getLatestHealthReport();
        return sendJson(res, 200, { report: report || null });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // POST /api/alerts/analyze — AI investigates a specific alert
    if (req.method === "POST" && url.pathname === "/api/alerts/analyze") {
      try {
        const body = await readJsonBody(req);
        const result = await analyzeAlert(body.alert || {}, body.llmOpts || {});
        return sendJson(res, 200, result);
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // POST /api/guardrails/classify — get risk classification for a command
    if (req.method === "POST" && url.pathname === "/api/guardrails/classify") {
      try {
        const body = await readJsonBody(req);
        const classification = classifyCommand(body.command || "");
        return sendJson(res, 200, { classification });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // POST /api/guardrails/confirm — issue a confirmation token for destructive ops
    if (req.method === "POST" && url.pathname === "/api/guardrails/confirm") {
      try {
        const body = await readJsonBody(req);
        const command = body.command || "";
        if (!command) return sendJson(res, 400, { error: "command required" });
        const classification = classifyCommand(command);
        if (classification.level === "blocked") {
          return sendJson(res, 403, { error: "Command is permanently blocked", classification });
        }
        const token = issueConfirmationToken(command, body.userId || null);
        return sendJson(res, 200, { token, classification, expiresIn: 300 });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // -----------------------------------------------------------------------
    // Persistent Memory & User Preferences (Pillar 3)
    // -----------------------------------------------------------------------
    if (url.pathname === "/api/user/preferences" && req.method === "GET") {
      const userId = getUserIdFromRequest(req) || url.searchParams.get("userId") || "default";
      const prefs = await getUserPreferences(userId);
      return sendJson(res, 200, { userId, preferences: prefs });
    }
    if (url.pathname === "/api/user/preferences" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const userId = getUserIdFromRequest(req) || body.userId || "default";
        await setUserPreferences(userId, body.preferences || body);
        const prefs = await getUserPreferences(userId);
        return sendJson(res, 200, { userId, preferences: prefs });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }
    if (url.pathname === "/api/user/facts" && req.method === "GET") {
      const userId = getUserIdFromRequest(req) || url.searchParams.get("userId") || "default";
      const factType = url.searchParams.get("type") || null;
      const facts = await getUserFacts(userId, factType, 20);
      return sendJson(res, 200, { userId, facts });
    }
    if (url.pathname === "/api/team/knowledge" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const entry = await addTeamKnowledge({
          topic: body.topic,
          content: body.content,
          tags: body.tags,
          contributedBy: getUserIdFromRequest(req) || body.contributedBy,
        });
        return sendJson(res, entry ? 201 : 500, entry || { error: "Failed to add" });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }
    if (url.pathname === "/api/team/knowledge" && req.method === "GET") {
      const search = url.searchParams.get("search") || "";
      const limit = Math.min(50, parseInt(url.searchParams.get("limit") || "10", 10));
      const results = await searchTeamKnowledge(search, limit);
      return sendJson(res, 200, { results });
    }

    // -----------------------------------------------------------------------
    // Task Planner (Pillar 4)
    // -----------------------------------------------------------------------
    if (url.pathname === "/api/plans" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        if (!body.goal) return sendJson(res, 400, { error: "goal required" });
        const plan = createPlan(body.goal, {
          userId: getUserIdFromRequest(req) || body.userId,
          conversationId: body.conversationId,
          ...body.context,
        });
        return sendJson(res, 201, { plan, planTag: renderPlanTag(plan) });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }
    if (url.pathname === "/api/plans" && req.method === "GET") {
      const userId = getUserIdFromRequest(req) || url.searchParams.get("userId");
      const status = url.searchParams.get("status");
      const plans = listPlans({ userId, status, limit: 30 });
      return sendJson(res, 200, { plans });
    }
    if (url.pathname.startsWith("/api/plans/") && req.method === "GET") {
      const planId = url.pathname.split("/")[3];
      const plan = getPlan(planId);
      if (!plan) return sendJson(res, 404, { error: "Plan not found" });
      return sendJson(res, 200, { plan, planTag: renderPlanTag(plan) });
    }
    if (url.pathname.match(/^\/api\/plans\/[^/]+\/approve$/) && req.method === "POST") {
      const planId = url.pathname.split("/")[3];
      const plan = await approvePlan(planId);
      if (!plan) return sendJson(res, 404, { error: "Plan not found" });
      return sendJson(res, 200, { plan });
    }
    if (url.pathname.match(/^\/api\/plans\/[^/]+\/rollback$/) && req.method === "POST") {
      const planId = url.pathname.split("/")[3];
      const result = await rollbackPlan(planId);
      if (!result) return sendJson(res, 404, { error: "Plan not found" });
      return sendJson(res, 200, result);
    }
    if (url.pathname.match(/^\/api\/plans\/[^/]+\/steps\/[^/]+$/) && req.method === "PATCH") {
      try {
        const parts = url.pathname.split("/");
        const planId = parts[3];
        const stepId = parts[5];
        const body = await readJsonBody(req);
        const plan = await markStepStatus(planId, stepId, body.status, {
          output: body.output, error: body.error, exitCode: body.exitCode,
        });
        if (!plan) return sendJson(res, 404, { error: "Plan or step not found" });
        return sendJson(res, 200, { plan });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // -----------------------------------------------------------------------
    // Integrations (Pillar 5) — Slack, Teams, PagerDuty, Webhook, Prometheus
    // -----------------------------------------------------------------------
    if (url.pathname === "/api/integrations" && req.method === "GET") {
      const cfg = await getIntegrationsConfig();
      return sendJson(res, 200, { config: redactConfig(cfg) });
    }
    if (url.pathname === "/api/integrations" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const updated = await setIntegrationsConfig(body || {});
        return sendJson(res, 200, { config: redactConfig(updated) });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }
    if (url.pathname.match(/^\/api\/integrations\/test\/[^/]+$/) && req.method === "POST") {
      const type = url.pathname.split("/").pop();
      const result = await testConnection(type);
      return sendJson(res, 200, { type, result });
    }
    if (url.pathname === "/api/integrations/notify" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const results = await notifyAll(body);
        return sendJson(res, 200, { results });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }
    if (url.pathname === "/api/integrations/prometheus" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const result = await queryPrometheus(body.query, body);
        return sendJson(res, 200, result);
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // -----------------------------------------------------------------------
    // Feature Flags — runtime state of each pillar
    // -----------------------------------------------------------------------
    if (url.pathname === "/api/feature-flags" && req.method === "GET") {
      return sendJson(res, 200, { flags: flagSnapshot() });
    }

    // -----------------------------------------------------------------------
    // Reasoning Traces (Pillar 2)
    // -----------------------------------------------------------------------
    if (url.pathname === "/api/reasoning/traces" && req.method === "GET") {
      const conversationId = url.searchParams.get("conversationId") || undefined;
      const limit = parseInt(url.searchParams.get("limit") || "20", 10);
      const traces = await getRecentTraces({ conversationId, limit });
      return sendJson(res, 200, { traces });
    }

    // GET /api/audit-log — paginated audit history for Pillar 7 audit viewer
    if (req.method === "GET" && url.pathname === "/api/audit-log") {
      try {
        const limit = parseInt(url.searchParams.get("limit") || "100", 10);
        const riskLevel = url.searchParams.get("riskLevel") || undefined;
        const userId = url.searchParams.get("userId") || undefined;
        const hours = url.searchParams.get("hours") ? parseInt(url.searchParams.get("hours"), 10) : undefined;
        const [entries, summary] = await Promise.all([
          getAuditLog({ limit, riskLevel, userId, hours }),
          getAuditSummary(hours || 24),
        ]);
        return sendJson(res, 200, { entries, summary });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // POST /api/alerts/execute-fix — runs a kubectl/oc command (dry-run or real)
    if (req.method === "POST" && url.pathname === "/api/alerts/execute-fix") {
      if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
      const auditStart = Date.now();
      let preflight = null;
      let command = "";
      let dryRun = false;
      let earlyResponded = false;   // true once we send the async 202 response
      let verifyJobId = null;
      try {
        const body = await readJsonBody(req);
        command = body.command || "";
        dryRun = !!body.dryRun;

        // Pillar 7: Guardrails preflight check (only if enabled)
        if (featureFlags.pillar7Guardrails()) {
          preflight = preflightCheck(command, {
            dryRun,
            confirmationToken: body.confirmationToken || null,
            userId: body.userId || null,
          });

          if (!preflight.allow) {
            // Audit the blocked attempt
            if (featureFlags.pillar7AuditLog()) {
              logAuditEvent({
                userId: body.userId || null,
                conversationId: body.conversationId || null,
                command,
                dryRun,
                classification: preflight.classification,
                allowed: false,
                blockReason: preflight.reason,
                durationMs: Date.now() - auditStart,
                ipAddress: req.socket?.remoteAddress || null,
              }).catch(() => {});
            }
            return sendJson(res, 403, {
              success: false,
              blocked: true,
              classification: preflight.classification,
              reason: preflight.reason,
              suggestion: preflight.suggestion,
              needsConfirmation: !!preflight.needsConfirmation,
              stderr: preflight.reason,
            });
          }
        }

        // Capture before-metrics for non-dry-run fixes
        let beforeMetrics = null;
        if (!dryRun && body.captureMetrics) {
          try {
            const meta = parseCommandTarget(command);
            const ns = meta.namespace || body.namespace || "";
            const resName = meta.name || body.resourceName || "";
            if (ns && resName) {
              const kindMatch = command.match(/\b(deployment|statefulset|daemonset|replicaset)\/([^\s]+)/i);
              const resKind = kindMatch?.[1]?.toLowerCase() || "deployment";
              const plural = resKind + "s";
              // Read deployment spec directly (bypass cache for accurate before-state)
              let specLimits = {};
              let specRequests = {};
              try {
                const wlBefore = await ocpFetch(`/apis/apps/v1/namespaces/${ns}/${plural}/${resName}`);
                specLimits = (wlBefore.spec?.template?.spec?.containers || [])[0]?.resources?.limits || {};
                specRequests = (wlBefore.spec?.template?.spec?.containers || [])[0]?.resources?.requests || {};
              } catch {}
              let podItems = [];
              try {
                const wlBefore = await ocpGet(`/apis/apps/v1/namespaces/${ns}/${plural}/${resName}`);
                const matchLabels = wlBefore.spec?.selector?.matchLabels || {};
                const labelParts = Object.entries(matchLabels).map(([k, v]) => `${k}=${v}`);
                if (labelParts.length > 0) {
                  const podData = await ocpGet(`/api/v1/namespaces/${ns}/pods?labelSelector=${encodeURIComponent(labelParts.join(","))}&limit=10`);
                  podItems = podData.items || [];
                }
              } catch {}
              if (podItems.length === 0) {
                try {
                  const podData = await ocpGet(`/api/v1/namespaces/${ns}/pods?limit=50`);
                  podItems = (podData.items || []).filter(p => p.metadata?.name?.startsWith(resName + "-"));
                } catch {}
              }
              const pm = await ocpGet(`/apis/metrics.k8s.io/v1beta1/namespaces/${ns}/pods`).catch(() => ({ items: [] }));
              const pod = podItems[0];
              if (pod) {
                const cs = (pod.status?.containerStatuses || [])[0];
                const pmMatch = (pm.items || []).find(m => m.metadata?.name === pod.metadata?.name);
                const memUsage = pmMatch?.containers?.[0]?.usage?.memory || null;
                const cpuUsage = pmMatch?.containers?.[0]?.usage?.cpu || null;
                beforeMetrics = {
                  podName: pod.metadata?.name || "—",
                  containerName: (pod.status?.containerStatuses || [])[0]?.name || (pod.spec?.containers || [])[0]?.name || "—",
                  memoryLimit: specLimits.memory || "—",
                  memoryRequest: specRequests.memory || "—",
                  memoryUsage: memUsage || "—",
                  cpuLimit: specLimits.cpu || "—",
                  cpuRequest: specRequests.cpu || "—",
                  cpuUsage: cpuUsage || "—",
                  restarts: cs?.restartCount ?? 0,
                  status: pod.status?.phase || "Unknown",
                  ready: cs?.ready ?? false,
                  containerState: cs?.state?.running ? "Running" : cs?.state?.waiting?.reason || cs?.state?.terminated?.reason || "Unknown",
                  timestamp: new Date().toISOString(),
                };
              }
            }
          } catch {}
        }

        const result = await executeFixCommand(command, { dryRun });

        // Audit the executed command (only if enabled)
        if (featureFlags.pillar7AuditLog()) {
          logAuditEvent({
            userId: body.userId || null,
            conversationId: body.conversationId || null,
            command,
            dryRun,
            classification: preflight?.classification,
            allowed: true,
            success: !!result.success,
            exitCode: result.exitCode,
            stdoutPreview: result.stdout,
            stderrPreview: result.stderr,
            durationMs: Date.now() - auditStart,
            clusterName: body.cluster || process.env.CLUSTER_NAME || null,
            ipAddress: req.socket?.remoteAddress || null,
          }).catch(() => {});
        }

        // Learning loop: record this fix outcome so future similar issues can
        // surface the team's proven approach. Skip dry-runs (no real change).
        if (!dryRun && command) {
          const meta = parseCommandTarget(command);
          leRecordResolution({
            cluster: process.env.CLUSTER_NAME || body.cluster || "local",
            namespace: meta.namespace || body.namespace || "",
            resourceName: meta.name || body.resourceName || "",
            signature: body.signature || null,
            command,
            summary: body.summary || meta.summary || "",
            success: !!result.success,
            user: body.user || body.conversationId || "",
          }).catch(() => {});
        }

        // Governance: record governed AI remediations (right-size / triage) to
        // the persistent audit trail so they surface in Audit → Audit Trail.
        // Cards opt in via `auditTitle`; dry-runs and read-only verifies are
        // never logged here.
        if (!dryRun && body.auditTitle) {
          logAuditTrailEvent({
            type: "action_taken",
            severity: result.success === false ? "warning" : "info",
            title: String(body.auditTitle).slice(0, 160),
            details: {
              command,
              success: result.success !== false,
              classification: preflight?.classification || null,
            },
            namespace: body.namespace || null,
            username: body.userId || body.user || "dashboard",
            source: "ai-remediation",
          }).catch(() => {});
          // Record to incident RAG for future retrieval
          recordIncidentResolution({
            symptom: {
              reason: body.reason || body.auditTitle?.match(/OOM|Crash|ImagePull|triage|rightsize/i)?.[0] || "remediation",
              podPattern: body.podName || command?.match(/(?:deployment|sts|ds)\/([^\s]+)/)?.[1] || "",
              namespace: body.namespace || "",
              exitCode: body.exitCode ?? null,
            },
            rootCause: body.auditTitle || command || "",
            resolution: command || "",
            outcome: result.success !== false ? "success" : "failed",
            resolvedAt: new Date().toISOString(),
            resolvedBy: "ai-remediation",
            timeToResolveMs: Date.now() - auditStart,
          }).catch(() => {});
        }
        // Production-grade async: for a real (non-dry-run) fix tied to an
        // incident, respond IMMEDIATELY (202) and run the pod-watch → verify →
        // auto-close → after-metrics in the background. The UI polls
        // /api/alerts/fix-status. This keeps the (possibly 60–90s) rollout off
        // the HTTP request path so it never trips a route/proxy timeout.
        if (!dryRun && result.success !== false && body.incidentSysId) {
          verifyJobId = "vfy-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
          setVerifyJob(verifyJobId, {
            status: "verifying", phase: "watching_pod",
            beforeMetrics, output: result.stdout || result.output || "",
            classification: preflight?.classification || null,
            incidentNumber: body.incidentNumber || null,
            appliedAt: new Date().toISOString(),
          });
          sendJson(res, 202, {
            success: true, applied: true, verifying: true, verifyJobId,
            beforeMetrics, output: result.stdout || result.output || "",
            classification: preflight?.classification || null,
          });
          earlyResponded = true;
        }

        // Post-fix validation & auto-close ServiceNow incident
        let validation = null;
        let incidentClosed = null;
        if (!dryRun && result.success !== false && body.incidentSysId) {
          try {
            const meta = parseCommandTarget(command);
            let ns = meta.namespace || body.namespace || "";
            let resourceKind = "";
            let resourceName = "";
            const kindNameMatch = command.match(/\b(deployment|statefulset|daemonset|replicaset)\/([^\s]+)/i);
            if (kindNameMatch) {
              resourceKind = kindNameMatch[1].toLowerCase();
              resourceName = kindNameMatch[2];
            } else {
              resourceKind = meta.resource || "";
              resourceName = meta.name || "";
            }
            if (!ns) { const nsMatch = command.match(/-n\s+(\S+)/); if (nsMatch) ns = nsMatch[1]; }
            if (ns && resourceName && /^(deployment|statefulset|daemonset)$/i.test(resourceKind)) {
              const rolloutStart = Date.now();
              const maxWait = 60_000;
              const pollInterval = 3_000;
              let stable = false;
              let lastCheck = null;
              const plural = resourceKind.toLowerCase() + "s";
              while (Date.now() - rolloutStart < maxWait) {
                await new Promise(r => setTimeout(r, pollInterval));
                try {
                  const wl = await ocpGet(`/apis/apps/v1/namespaces/${ns}/${plural}/${resourceName}`);
                  const desired = wl.spec?.replicas || 1;
                  const ready = wl.status?.readyReplicas || 0;
                  const updated = wl.status?.updatedReplicas || 0;
                  const unavail = wl.status?.unavailableReplicas || 0;
                  lastCheck = { desired, ready, updated, unavailable: unavail };
                  if (ready >= desired && updated >= desired && unavail === 0) { stable = true; break; }
                } catch { break; }
              }
              let podHealth = [];
              const desiredReplicas = lastCheck?.desired || 1;
              // Poll the actual pods until they are Running & Ready (not just a
              // single snapshot). This makes allPodsHealthy — and therefore the
              // incident close — a confirmed "pod is up" signal, not a race.
              const _phStart = Date.now();
              const _phMaxWait = 45_000;
              const capturePods = async () => {
                const wlSpec = await ocpFetch(`/apis/apps/v1/namespaces/${ns}/${plural}/${resourceName}`).catch(() => null);
                const matchLabels = wlSpec?.spec?.selector?.matchLabels || {};
                const selectorStr = Object.entries(matchLabels).map(([k, v]) => `${k}=${v}`).join(",");
                const labelQuery = selectorStr || `app=${resourceName}`;
                const podData = await ocpFetch(`/api/v1/namespaces/${ns}/pods?labelSelector=${encodeURIComponent(labelQuery)}&limit=50`);
                const activePods = (podData.items || [])
                  .filter(p => !p.metadata?.deletionTimestamp)
                  .sort((a, b) => new Date(b.metadata?.creationTimestamp || 0) - new Date(a.metadata?.creationTimestamp || 0))
                  .slice(0, desiredReplicas);
                return activePods.map(p => ({
                  name: p.metadata.name,
                  phase: p.status?.phase,
                  ready: (p.status?.containerStatuses || []).length > 0 && (p.status?.containerStatuses || []).every(c => c.ready),
                  restarts: Math.max(0, ...(p.status?.containerStatuses || []).map(c => c.restartCount || 0)),
                }));
              };
              while (true) {
                try { podHealth = await capturePods(); } catch {}
                const healthyNow = podHealth.length >= Math.min(desiredReplicas, 1) && podHealth.every(p => p.phase === "Running" && p.ready);
                if (healthyNow || Date.now() - _phStart >= _phMaxWait) break;
                await new Promise(r => setTimeout(r, 3000));
              }
              // Healthy requires the expected pod(s) to actually be Running &
              // Ready — an empty pod list is NOT vacuously healthy for a rollout.
              const allPodsHealthy = podHealth.length >= Math.min(desiredReplicas, 1) && podHealth.every(p => p.phase === "Running" && p.ready);
              validation = { stable, rolloutDurationMs: Date.now() - rolloutStart, ...lastCheck, pods: podHealth, allPodsHealthy, passed: stable && allPodsHealthy };
            } else {
              validation = { passed: true, note: "Non-rollout fix — command succeeded" };
            }
            if (validation.passed) {
              try {
                const rolloutStatus = validation.stable
                  ? `Stable — ${validation.ready || 0}/${validation.desired || 0} replicas ready`
                  : validation.note || "triggered";
                const evidence = [];
                if (body.incidentDiagnosis) evidence.push(body.incidentDiagnosis);
                if (body.incidentEvidence) {
                  (Array.isArray(body.incidentEvidence) ? body.incidentEvidence : [body.incidentEvidence]).forEach(e => evidence.push(e));
                }
                if (validation.pods?.length) {
                  evidence.push(`Post-fix: ${validation.pods.filter(p => p.ready).length}/${validation.pods.length} pods healthy`);
                }
                const resolutionObj = {
                  incidentNumber: body.incidentNumber || "",
                  severity: body.incidentSeverity || "N/A",
                  podName: body.podName || resourceName || "N/A",
                  namespace: ns || "N/A",
                  deploymentName: resourceKind ? `${resourceKind}/${resourceName}` : resourceName || "N/A",
                  cluster: body.cluster || process.env.CLUSTER_NAME || "local",
                  rootCause: body.incidentRootCause || body.incidentDiagnosis || "See diagnosis",
                  evidence,
                  logErrors: Array.isArray(body.logErrors) ? body.logErrors : [],
                  errorLines: Array.isArray(body.errorLines) ? body.errorLines : [],
                  fixTitle: body.fixTitle || body.auditTitle || command.split(/\s/).slice(0, 4).join(" "),
                  fixCommand: command,
                  fixResult: result.stdout ? result.stdout.slice(0, 500) : "success",
                  fixRisk: body.fixRisk || preflight?.classification?.level || "low",
                  rolloutStatus,
                  timeline: Array.isArray(body.incidentTimeline) ? body.incidentTimeline : [],
                };
                const snowResult = await snowResolveIncident(body.incidentSysId, {
                  closeCode: "Solved (Permanently)",
                  closeNotes: `Auto-resolved by TCS Agentic AI. Fix: ${command}. Validation: passed. ${validation.pods?.length ? `${validation.pods.filter(p => p.ready).length}/${validation.pods.length} pods healthy.` : ""}`,
                  resolution: resolutionObj,
                });
                // snowResolveIncident no longer throws on close-only failure — it
                // returns { closed, detailsSaved, closeError }. Details are always
                // saved to ServiceNow; the close is best-effort.
                incidentClosed = {
                  success: snowResult?.closed === true,
                  detailsSaved: snowResult?.detailsSaved === true,
                  incidentNumber: body.incidentNumber || null,
                  state: snowResult?.closed ? "Resolved" : "Updated (close pending)",
                  closeError: snowResult?.closeError || null,
                };
              } catch (snowErr) {
                incidentClosed = { success: false, detailsSaved: false, error: snowErr.message };
              }
            } else {
              incidentClosed = { success: false, reason: "Validation failed — incident remains open for manual review" };
            }
          } catch (valErr) {
            validation = { passed: false, error: valErr.message };
            incidentClosed = { success: false, reason: `Validation error: ${valErr.message}` };
          }
        }
        // Capture after-metrics for comparison — but first WATCH the workload
        // until its rolling update completes (new pod Running & Ready), so the
        // Before/After reflects the healthy pod, never a mid-rollout snapshot.
        let afterMetrics = null;
        let afterPodReady = false;
        if (!dryRun && beforeMetrics && validation) {
          try {
            const _m = parseCommandTarget(command);
            const _ns = _m.namespace || body.namespace || "";
            const _name = _m.name || body.resourceName || "";
            const _km = command.match(/\b(deployment|statefulset|daemonset|replicaset)\/([^\s]+)/i);
            const _plural = (_km?.[1]?.toLowerCase() || "deployment") + "s";
            if (_ns && _name) {
              const _start = Date.now();
              const _maxWait = 60_000;   // watch up to 60s for the pod to be Ready
              // brief initial pause so the rollout actually begins
              await new Promise(r => setTimeout(r, 2000));
              while (Date.now() - _start < _maxWait) {
                try {
                  const _wl = await ocpFetch(`/apis/apps/v1/namespaces/${_ns}/${_plural}/${_name}`);
                  const _des = _wl.spec?.replicas ?? 1;
                  const _ready = _wl.status?.readyReplicas ?? 0;
                  const _updated = _wl.status?.updatedReplicas ?? 0;
                  const _unavail = _wl.status?.unavailableReplicas ?? 0;
                  if (_ready >= _des && _updated >= _des && _unavail === 0) { afterPodReady = true; break; }
                } catch {}
                await new Promise(r => setTimeout(r, 3000));
              }
            } else {
              await new Promise(r => setTimeout(r, 5000));
            }
          } catch { await new Promise(r => setTimeout(r, 5000)); }
          try {
            const meta = parseCommandTarget(command);
            const aNs = meta.namespace || body.namespace || "";
            const aResName = meta.name || body.resourceName || "";
            if (aNs && aResName) {
              const kindMatch = command.match(/\b(deployment|statefulset|daemonset|replicaset)\/([^\s]+)/i);
              const resKind = kindMatch?.[1]?.toLowerCase() || "deployment";
              const plural = resKind + "s";
              // Bypass cache — read the updated Deployment spec directly
              let specLimits = {};
              let specRequests = {};
              let afterPodItems = [];
              let afterDesired = 1;
              try {
                const wlAfter = await ocpFetch(`/apis/apps/v1/namespaces/${aNs}/${plural}/${aResName}`);
                afterDesired = wlAfter?.spec?.replicas || 1;
                specLimits = (wlAfter.spec?.template?.spec?.containers || [])[0]?.resources?.limits || {};
                specRequests = (wlAfter.spec?.template?.spec?.containers || [])[0]?.resources?.requests || {};
                const matchLabels = wlAfter.spec?.selector?.matchLabels || {};
                const labelParts = Object.entries(matchLabels).map(([k, v]) => `${k}=${v}`);
                if (labelParts.length > 0) {
                  const podData = await ocpFetch(`/api/v1/namespaces/${aNs}/pods?labelSelector=${encodeURIComponent(labelParts.join(","))}&limit=10`);
                  afterPodItems = podData.items || [];
                }
              } catch {}
              if (afterPodItems.length === 0) {
                try {
                  const podData = await ocpFetch(`/api/v1/namespaces/${aNs}/pods?limit=50`);
                  afterPodItems = (podData.items || []).filter(p => p.metadata?.name?.startsWith(aResName + "-"));
                } catch {}
              }
              // Filter out terminating pods, keep only the newest N matching desired replicas
              afterPodItems = afterPodItems
                .filter(p => !p.metadata?.deletionTimestamp)
                .sort((a, b) => new Date(b.metadata?.creationTimestamp || 0) - new Date(a.metadata?.creationTimestamp || 0))
                .slice(0, afterDesired);
              const allPods = afterPodItems;
              const runningPods = allPods.filter(p =>
                p.status?.phase === "Running" && (p.status?.containerStatuses || []).some(c => c.ready)
              );
              const pm = await ocpFetch(`/apis/metrics.k8s.io/v1beta1/namespaces/${aNs}/pods`).catch(() => ({ items: [] }));
              const pod = runningPods[0] || allPods[0];
              if (pod) {
                const cs = (pod.status?.containerStatuses || [])[0];
                const pmMatch = (pm.items || []).find(m => m.metadata?.name === pod.metadata?.name);
                const podPhase = pod.status?.phase || "Unknown";
                const podState = cs?.state?.running ? "Running"
                  : cs?.state?.waiting?.reason || cs?.state?.terminated?.reason || "Pending";
                afterMetrics = {
                  podName: pod.metadata?.name || "—",
                  containerName: cs?.name || (pod.spec?.containers || [])[0]?.name || "—",
                  memoryLimit: specLimits.memory || "—",
                  memoryRequest: specRequests.memory || "—",
                  memoryUsage: pmMatch?.containers?.[0]?.usage?.memory || "pending",
                  cpuLimit: specLimits.cpu || "—",
                  cpuRequest: specRequests.cpu || "—",
                  cpuUsage: pmMatch?.containers?.[0]?.usage?.cpu || "pending",
                  restarts: cs?.restartCount ?? 0,
                  status: podPhase,
                  ready: cs?.ready ?? false,
                  containerState: podState,
                  podCount: `${runningPods.filter(p => (p.status?.containerStatuses || []).every(c => c.ready)).length}/${allPods.length}`,
                  timestamp: new Date().toISOString(),
                };
              } else {
                afterMetrics = {
                  podName: "pending",
                  containerName: "—",
                  memoryLimit: specLimits.memory || "—",
                  memoryRequest: specRequests.memory || "—",
                  memoryUsage: "pending",
                  cpuLimit: specLimits.cpu || "—",
                  cpuRequest: specRequests.cpu || "—",
                  cpuUsage: "pending",
                  restarts: 0,
                  status: "Rolling out",
                  ready: false,
                  containerState: "ContainerCreating",
                  podCount: "0/?",
                  timestamp: new Date().toISOString(),
                };
              }
            }
          } catch {}
        }
        // Post before/after comparison (with fresh after-metrics) as a follow-up
        // work note. Decoupled from close success — as long as the incident exists
        // and details were saved, the comparison + timeline are recorded in
        // ServiceNow even if the state-close transition failed.
        if (body.incidentSysId && (incidentClosed?.detailsSaved || incidentClosed?.success)) {
          const beforeAfterNotes = [];
          if (beforeMetrics || afterMetrics) {
            beforeAfterNotes.push(`── POST-FIX VERIFICATION (live) ─────`);
            if (beforeMetrics?.podName) beforeAfterNotes.push(`  Pod: ${beforeMetrics.podName} → ${afterMetrics?.podName || "pending"}`);
            if (beforeMetrics?.containerName) beforeAfterNotes.push(`  Container: ${beforeMetrics.containerName}`);
            const fields = ["status", "containerState", "ready", "restarts", "memoryLimit", "memoryRequest", "memoryUsage", "cpuLimit", "cpuUsage"];
            const labels = { status: "Pod Phase", containerState: "Container State", ready: "Ready", restarts: "Restarts", memoryLimit: "Memory Limit", memoryRequest: "Memory Request", memoryUsage: "Memory Usage", cpuLimit: "CPU Limit", cpuUsage: "CPU Usage" };
            for (const f of fields) {
              const bv = beforeMetrics?.[f] ?? "—";
              const av = afterMetrics?.[f] ?? "—";
              if (bv === "—" && av === "—") continue;
              beforeAfterNotes.push(`  ${labels[f]}: ${bv} → ${av}`);
            }
            if (afterMetrics?.podCount) beforeAfterNotes.push(`  Healthy Pods: ${afterMetrics.podCount}`);
          }
          if (beforeAfterNotes.length > 0) {
            beforeAfterNotes.push(`\n  Total Resolution Time: ${((Date.now() - auditStart) / 1000).toFixed(1)}s`);
            beforeAfterNotes.push(`  Incident Status: ${incidentClosed?.success ? "Resolved ✓" : "Details saved — close pending manual review"}`);
            snowUpdateRecord("incident", body.incidentSysId, { work_notes: beforeAfterNotes.join("\n") }).catch(() => {});
          }
        }
        const resolutionTimeline = {
          fixAppliedAt: beforeMetrics?.timestamp || new Date().toISOString(),
          validationAt: afterMetrics?.timestamp || new Date().toISOString(),
          resolvedAt: incidentClosed?.success ? new Date().toISOString() : null,
          totalDurationMs: Date.now() - auditStart,
        };
        // Async path: response already sent — store the final result for polling.
        if (earlyResponded) {
          setVerifyJob(verifyJobId, {
            status: incidentClosed?.success ? "resolved" : (validation && validation.passed === false ? "failed" : "applied"),
            phase: "done",
            validation, incidentClosed, afterMetrics, resolutionTimeline,
            classification: preflight?.classification,
          });
          return;
        }
        return sendJson(res, 200, { ...result, classification: preflight?.classification, validation, incidentClosed, beforeMetrics, afterMetrics, resolutionTimeline });
      } catch (e) {
        if (featureFlags.pillar7AuditLog()) logAuditEvent({
          command,
          dryRun,
          classification: preflight?.classification,
          allowed: true,
          success: false,
          stderrPreview: e.message,
          durationMs: Date.now() - auditStart,
        }).catch(() => {});
        // Async path: response already sent — record the failure for polling.
        if (earlyResponded) {
          setVerifyJob(verifyJobId, { status: "failed", phase: "error", error: e.message });
          return;
        }
        return sendJson(res, 500, { success: false, stderr: e.message });
      }
    }

    // GET /api/alerts/fix-status?jobId=… — poll async fix-verification result
    if (req.method === "GET" && url.pathname === "/api/alerts/fix-status") {
      const jobId = url.searchParams.get("jobId");
      const job = jobId ? _verifyJobs.get(jobId) : null;
      if (!job) { sendJson(res, 404, { error: "job not found", status: "unknown" }); return; }
      sendJson(res, 200, job);
      return;
    }

    // POST /api/demo/setup-incident — deploy a deliberately broken pod for demo
    if (req.method === "POST" && url.pathname === "/api/demo/setup-incident") {
      try {
        const body = await readJsonBody(req);
        const ns = body.namespace || "demo-incident";
        const appName = body.appName || "demo-oom-app";
        const memLimit = body.memoryLimit || "32Mi";
        // Create namespace if needed
        await ocpGet(`/api/v1/namespaces/${ns}`).catch(async () => {
          await ocpPost("/api/v1/namespaces", { apiVersion: "v1", kind: "Namespace", metadata: { name: ns } });
        });
        // Deploy a pod that will OOMKill (stress with low memory limit)
        const deployment = {
          apiVersion: "apps/v1", kind: "Deployment",
          metadata: { name: appName, namespace: ns, labels: { app: appName, "demo-type": "incident-response" } },
          spec: {
            replicas: 1,
            selector: { matchLabels: { app: appName } },
            template: {
              metadata: { labels: { app: appName } },
              spec: { containers: [{
                name: appName,
                image: "registry.access.redhat.com/ubi8/ubi-minimal:latest",
                command: ["sh", "-c", "echo 'Demo app starting — will exceed memory limit'; while true; do head -c 5M /dev/urandom >> /tmp/memfill 2>/dev/null; sleep 1; done"],
                resources: { limits: { memory: memLimit, cpu: "100m" }, requests: { memory: memLimit, cpu: "50m" } },
              }] },
            },
          },
        };
        // Delete existing deployment if any
        try { await ocpDelete(`/apis/apps/v1/namespaces/${ns}/deployments/${appName}`); } catch {}
        await new Promise(r => setTimeout(r, 1000));
        await ocpPost(`/apis/apps/v1/namespaces/${ns}/deployments`, deployment);
        return sendJson(res, 200, {
          success: true,
          message: `Demo deployment "${appName}" created in namespace "${ns}" with ${memLimit} memory limit. It will OOMKill within 30-60 seconds.`,
          hint: `Ask: "why is my pod ${appName} in namespace ${ns} crashing?"`,
          namespace: ns, appName, memoryLimit: memLimit,
        });
      } catch (e) {
        return sendJson(res, 500, { success: false, error: e.message });
      }
    }

    // POST /api/demo/cleanup — remove demo incident pods
    if (req.method === "POST" && url.pathname === "/api/demo/cleanup") {
      try {
        const body = await readJsonBody(req);
        const ns = body.namespace || "demo-incident";
        await ocpDelete(`/api/v1/namespaces/${ns}`).catch(() => {});
        return sendJson(res, 200, { success: true, message: `Demo namespace "${ns}" deleted.` });
      } catch (e) {
        return sendJson(res, 500, { success: false, error: e.message });
      }
    }

    // GET /api/pod-status — refresh pod status + metrics for a label selector
    if (req.method === "GET" && url.pathname === "/api/pod-status") {
      try {
        const namespace = url.searchParams.get("namespace");
        const labelSelector = url.searchParams.get("labelSelector");
        if (!namespace || !labelSelector) {
          return sendJson(res, 400, { error: "namespace and labelSelector required" });
        }
        const pods = await fetchPodStatus(namespace, labelSelector);
        return sendJson(res, 200, { pods });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // POST /api/itsm/submit — submit a change request or incident
    if (req.method === "POST" && url.pathname === "/api/itsm/submit") {
      try {
        const body = await readJsonBody(req);
        const { type, fields, preflightReport, upgradeInfo, conversationId: submitConvId } = body;
        if (!type || !fields) {
          return sendJson(res, 400, { error: "Missing type or fields" });
        }

        if (!isServiceNowEnabled()) {
          const ticketId = type === "change_request"
            ? `CR-${Date.now().toString(36).toUpperCase()}`
            : `INC-${Date.now().toString(36).toUpperCase()}`;
          if (dbEnabled()) {
            try {
              await dbQuery(
                `INSERT INTO itsm_tickets (ticket_id, type, title, fields, status, created_at)
                 VALUES ($1, $2, $3, $4, $5, NOW())`,
                [ticketId, type, fields.title || "", JSON.stringify(fields), "saved_locally"]
              );
            } catch { /* table may not exist yet */ }
          }
          return sendJson(res, 200, {
            success: true,
            ticketId,
            status: "saved_locally",
            message: `${type === "change_request" ? "Change Request" : "Incident"} saved locally as ${ticketId}. Configure ServiceNow credentials in Settings to submit directly.`,
          });
        }

        // Submit to ServiceNow
        let result;
        const plannedDate = fields.plannedDate || "";
        const endDate = plannedDate ? new Date(new Date(plannedDate).getTime() + 4 * 3600000).toISOString().slice(0, 16).replace("T", " ") : "";
        if (type === "change_request") {
          result = await snowCreateCR({
            shortDescription: fields.title || "",
            description: fields.description || "",
            type: fields.changeType || "normal",
            priority: (fields.priority || "3").charAt(0),
            risk: fields.risk || "moderate",
            impact: (fields.priority || "3").charAt(0),
            assignmentGroup: fields.assignmentGroup || "",
            justification: fields.justification || "",
            implementationPlan: fields.implementationPlan || "",
            backoutPlan: fields.rollback || "",
            testPlan: fields.validation || "",
            startDate: plannedDate,
            endDate,
            workNotes: [
              fields.impact || "",
              fields.communicationPlan || "",
            ].filter(Boolean).join("\n\n"),
          });
        } else {
          result = await snowCreateIncident({
            shortDescription: fields.title || "",
            description: [
              fields.description || "",
              fields.workaround ? `\nWorkaround: ${fields.workaround}` : "",
            ].filter(Boolean).join("\n"),
            urgency: (fields.urgency || "2").charAt(0),
            impact: (fields.impact || "2").charAt(0),
            category: fields.category || "Infrastructure",
            assignmentGroup: fields.assignmentGroup || "",
          });
        }

        const record = result?.result || result;
        const number = record?.number || record?.sys_id || "N/A";
        const sysId = record?.sys_id || "";

        // Attach HTML pre-assessment report if a preflight report is present
        let attachmentId = "";
        if (preflightReport && sysId && type === "change_request") {
          try {
            const htmlReport = generatePreflightHTML(preflightReport, number, fields);
            const buf = Buffer.from(htmlReport, "utf-8");
            const attResult = await snowAttachFile(
              "change_request", sysId,
              `Pre-Assessment_Report_${number}.html`,
              "text/html",
              buf,
            );
            attachmentId = attResult?.result?.sys_id || "";
            console.log(`[itsm] Attached pre-assessment HTML report to ${number}`);
          } catch (attErr) {
            console.warn(`[itsm] Failed to attach report to ${number}: ${attErr.message}`);
          }
        }

        // Track the CR for approval monitoring in chat
        if (sysId && type === "change_request" && (upgradeInfo || preflightReport)) {
          const convId = submitConvId || upgradeInfo?.conversationId || "";
          if (convId) {
            trackSubmittedCR(convId, {
              ticketId: number,
              sysId,
              cluster: validateClusterParam(body.cluster || url.searchParams.get("cluster") || "local") || "local",
              targetVersion: upgradeInfo?.targetVersion || preflightReport?.targetVersion || "",
              fromVersion: upgradeInfo?.fromVersion || preflightReport?.fromVersion || "",
              preflightReport,
            });
          }
        }

        // Persist CR to tracking table
        const _snCluster = validateClusterParam(body.cluster || url.searchParams.get("cluster") || "local") || "local";
        try {
          await trackCR({
            ticketId: number,
            sysId: sysId || null,
            conversationId: submitConvId || upgradeInfo?.conversationId || null,
            title: fields.short_description || fields.title || '',
            targetVersion: upgradeInfo?.targetVersion || '',
            fromVersion: upgradeInfo?.fromVersion || '',
            channel: upgradeInfo?.channel || '',
            upgradeType: upgradeInfo?.upgradeType || '',
            scheduledDate: fields.planned_start_date || fields.start_date || null,
            preflightReport: preflightReport || null,
            cluster: _snCluster,
          });
        } catch (e) {}

        // Record in audit trail
        if (await dbEnabled()) {
          dbQuery(
            `INSERT INTO executed_actions (action, target, namespace, success, result, cluster)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              type === "change_request" ? "create_change_request" : "create_incident",
              number,
              "servicenow",
              true,
              JSON.stringify({ ticketId: number, sysId, title: fields.title || "" }),
              _snCluster,
            ]
          ).catch(() => {});
        }

        return sendJson(res, 200, {
          success: true,
          ticketId: number,
          sysId,
          attachmentId,
          status: "submitted",
          message: `${type === "change_request" ? "Change Request" : "Incident"} ${number} created in ServiceNow.`,
        });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // POST /api/servicenow/resolve-incident — close an incident after successful fix
    if (req.method === "POST" && url.pathname === "/api/servicenow/resolve-incident") {
      try {
        const body = await readJsonBody(req);
        const { sysId, closeNotes, workNotes, resolution } = body;
        if (!sysId) return sendJson(res, 400, { error: "sysId required" });
        const result = await snowResolveIncident(sysId, {
          closeNotes: closeNotes || "Resolved by TCS Agentic AI — fix applied and validated",
          workNotes: workNotes || "",
          resolution: resolution || null,
        });
        // snowResolveIncident returns { closed, detailsSaved, closeError }. Details
        // are always saved; close is best-effort. Report both so the UI can show
        // "Resolved" vs "Details saved — close pending" without a hard error.
        return sendJson(res, 200, {
          success: result?.closed === true,
          detailsSaved: result?.detailsSaved === true,
          closeError: result?.closeError || null,
          result: result?.result || result,
        });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // GET /api/intelligence/playbook — top patterns from team history
    if (req.method === "GET" && url.pathname === "/api/intelligence/playbook") {
      try {
        const limit = Math.min(parseInt(url.searchParams.get("limit"), 10) || 20, 100);
        const sinceDays = Math.min(parseInt(url.searchParams.get("sinceDays"), 10) || 90, 365);
        const pc = requestedCluster(url);
        const playbook = (await getTeamPlaybook({ limit, sinceDays })).map((p) => {
          const cl = (p.clusters || []).filter(Boolean);
          const here = !cl.length || cl.some((c) => sameCluster(c, pc));
          return { ...p, here, learnedOn: here ? null : cl.filter((c) => !sameCluster(c, pc)) };
        }).sort((a, b) => Number(b.here) - Number(a.here));
        const stats = await getIncidentStats({ sinceDays });
        return sendJson(res, 200, { playbook, stats, sinceDays });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // GET /api/intelligence/similar?signature=X — find historical incidents matching signature
    if (req.method === "GET" && url.pathname === "/api/intelligence/similar") {
      try {
        const signature = url.searchParams.get("signature") || "";
        const rawCluster = url.searchParams.get("cluster") || null;
        const cluster = rawCluster ? (validateClusterParam(rawCluster) || rawCluster) : null;
        const sinceDays = Math.min(parseInt(url.searchParams.get("sinceDays"), 10) || 90, 365);
        const limit = Math.min(parseInt(url.searchParams.get("limit"), 10) || 5, 50);
        if (!signature) return sendJson(res, 400, { error: "signature is required" });
        const matches = await findSimilarIncidents(signature, { cluster, sinceDays, limit });
        return sendJson(res, 200, { matches, signature, sinceDays });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    // GET /api/alerts — unified: Alertmanager + K8s warning events
    if (req.method === "GET" && url.pathname === "/api/alerts") {
      const _ac = url.searchParams.get("cluster");
      if (_ac && _ac !== "local") {
        const cached = getAgentCachedResponse(_ac, "/api/alerts");
        if (cached) return sendJson(res, 200, cached);
      }
      if (!_ac || _ac === "local") {
        const lc = getLocalCache("/api/alerts");
        if (lc) return sendJson(res, 200, lc);
      }
      try {
        const clusterResult = await withClusterContext(url, () => Promise.allSettled([
          listFiringAlerts(),
          ocpGet("/api/v1/events"),
        ]));

        // Remote cluster returned null — no live data, try stale cache
        if (clusterResult === null) {
          const stale = getAgentCachedResponse(_ac, "/api/alerts", { skipFreshnessCheck: true });
          if (stale) return sendJson(res, 200, stale);
          return sendJson(res, 503, { error: "Remote cluster is not reachable", alerts: [], summary: { critical: 0, warning: 0, info: 0 } });
        }

        const [promAlerts, eventsResp] = clusterResult;
        const unified = [];
        const scopeCluster = (_ac && _ac !== "local") ? _ac : "local";

        // Alertmanager (Prometheus) alerts
        const amAlerts = promAlerts.status === "fulfilled" ? promAlerts.value || [] : [];
        for (const a of amAlerts) {
          unified.push({
            source: "alertmanager",
            name: a.name,
            severity: a.severity || "warning",
            namespace: a.namespace || "",
            resource: a.pod ? `pod/${a.pod}` : "",
            summary: a.summary || a.description || "",
            since: a.startsAt || "",
            count: 1,
            labels: a.labels || {},
          });
        }

        // Kubernetes warning events
        const evItems = eventsResp.status === "fulfilled" ? (eventsResp.value?.items || []) : [];
        const warnings = evItems
          .filter((e) => e.type === "Warning")
          .sort((a, b) =>
            new Date(b.lastTimestamp || b.metadata.creationTimestamp) -
            new Date(a.lastTimestamp || a.metadata.creationTimestamp)
          )
          .slice(0, 50);
        for (const e of warnings) {
          const reason = (e.reason || "").toLowerCase();
          let severity = "warning";
          if (reason.includes("backoff") || reason.includes("oomkill") || reason.includes("failed") || reason.includes("unhealthy"))
            severity = "critical";
          unified.push({
            source: "events",
            name: e.reason || "Event",
            severity,
            namespace: e.metadata.namespace || "",
            resource: `${(e.involvedObject.kind || "").toLowerCase()}/${e.involvedObject.name}`,
            summary: (e.message || "").substring(0, 200),
            since: e.lastTimestamp || e.metadata.creationTimestamp,
            count: e.count || 1,
            labels: {},
          });
        }

        // Sort by severity (critical first), then by time
        const sevOrder = { critical: 0, warning: 1, info: 2 };
        unified.sort((a, b) => (sevOrder[a.severity] ?? 2) - (sevOrder[b.severity] ?? 2) || new Date(b.since) - new Date(a.since));

        // Mark silenced alerts — scoped to the requesting cluster
        const now = Date.now();
        for (const a of unified) {
          const key = `${scopeCluster}|${a.name}|${a.namespace}`;
          const silence = silencedAlerts.get(key);
          if (silence && new Date(silence.expiresAt).getTime() > now) {
            a.silenced = true;
            a.silenceExpiresAt = silence.expiresAt;
          }
        }

        const summary = { critical: 0, warning: 0, info: 0 };
        for (const a of unified) {
          if (!a.silenced) summary[a.severity] = (summary[a.severity] || 0) + 1;
        }

        const _alertResult = { alerts: unified, summary };
        if (!_ac || _ac === "local") setLocalCache("/api/alerts", _alertResult);
        return sendJson(res, 200, _alertResult);
      } catch (err) {
        if (_ac && _ac !== "local") {
          const cached = getAgentCachedResponse(_ac, "/api/alerts", { skipFreshnessCheck: true });
          if (cached) return sendJson(res, 200, cached);
        }
        return sendJson(res, 200, { alerts: [], summary: { critical: 0, warning: 0, info: 0 }, error: err.message });
      }
    }

    // POST /api/alerts/silence — silence an alert (stored in-memory + optionally DB)
    if (req.method === "POST" && url.pathname === "/api/alerts/silence") {
      try {
        const body = await readJsonBody(req);
        const { name, namespace, duration, cluster } = body;
        if (!name) return sendJson(res, 400, { error: "Missing alert name" });
        const cl = validateClusterParam(cluster || url.searchParams.get("cluster") || "local");
        if (cl === null) return rejectUnknownCluster(res);
        const durationMs = (duration || 60) * 60 * 1000;
        const entry = { name, namespace: namespace || "", cluster: cl, silencedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + durationMs).toISOString(), duration: duration || 60 };
        silencedAlerts.set(`${cl}|${name}|${namespace || ""}`, entry);
        try {
          await dbQuery("INSERT INTO silenced_alerts (name, namespace, cluster, silenced_at, expires_at) VALUES ($1, $2, $3, $4, $5)", [name, namespace || "", cl, entry.silencedAt, entry.expiresAt]);
        } catch { /* DB optional */ }
        return sendJson(res, 200, { ok: true, silence: entry });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // DELETE /api/alerts/silence — unsilence an alert
    if (req.method === "DELETE" && url.pathname === "/api/alerts/silence") {
      try {
        const body = await readJsonBody(req);
        const { name, namespace, cluster } = body;
        const cl = validateClusterParam(cluster || url.searchParams.get("cluster") || "local");
        if (cl === null) return rejectUnknownCluster(res);
        silencedAlerts.delete(`${cl}|${name}|${namespace || ""}`);
        try {
          await dbQuery("DELETE FROM silenced_alerts WHERE name = $1 AND namespace = $2 AND cluster = $3", [name, namespace || "", cl]);
        } catch { /* DB optional */ }
        return sendJson(res, 200, { ok: true });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // GET /api/alerts/silences — list active silences (scoped to requested cluster)
    if (req.method === "GET" && url.pathname === "/api/alerts/silences") {
      const cl = validateClusterParam(null, url) || "local";
      const now = Date.now();
      const active = [];
      for (const [key, s] of silencedAlerts) {
        if (new Date(s.expiresAt).getTime() <= now) { silencedAlerts.delete(key); continue; }
        if ((s.cluster || "local") === cl) active.push(s);
      }
      return sendJson(res, 200, { silences: active });
    }

    // GET /api/alerts/history — alert count trend over last 24h (hourly buckets)
    if (req.method === "GET" && url.pathname === "/api/alerts/history") {
      try {
        const now = Date.now();
        const buckets = [];
        for (let i = 23; i >= 0; i--) {
          buckets.push({ hour: new Date(now - i * 3600000).toISOString().slice(11, 13) + ":00", critical: 0, warning: 0, info: 0 });
        }
        const eventsResult = await withClusterContext(url, () => ocpGet("/api/v1/events")).catch(() => null);
        if (eventsResult === null) return sendJson(res, 200, { buckets: [], error: "Remote cluster not reachable" });
        for (const e of (eventsResult?.items || [])) {
          if (e.type !== "Warning") continue;
          const ts = new Date(e.lastTimestamp || e.metadata.creationTimestamp).getTime();
          const age = now - ts;
          if (age > 24 * 3600000 || age < 0) continue;
          const bucketIdx = 23 - Math.floor(age / 3600000);
          if (bucketIdx < 0 || bucketIdx > 23) continue;
          const reason = (e.reason || "").toLowerCase();
          const sev = (reason.includes("backoff") || reason.includes("oomkill") || reason.includes("failed") || reason.includes("unhealthy")) ? "critical" : "warning";
          buckets[bucketIdx][sev] += (e.count || 1);
        }
        return sendJson(res, 200, { buckets });
      } catch (err) {
        return sendJson(res, 200, { buckets: [], error: err.message });
      }
    }

    // GET/POST /api/settings/notifications — notification webhook config
    if (url.pathname === "/api/settings/notifications") {
      const NOTIF_PATH = process.env.NOTIF_SETTINGS_PATH || "/data/mcp-notification-settings.json";
      if (req.method === "GET") {
        const cfg = await loadState("notification_settings", NOTIF_PATH).catch(() => null);
        return sendJson(res, 200, cfg || { webhookUrl: "", channel: "", enabled: false, severities: ["critical"] });
      }
      if (req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const cfg = {
            webhookUrl: body.webhookUrl || "",
            channel: body.channel || "",
            enabled: !!body.enabled,
            severities: Array.isArray(body.severities) ? body.severities : ["critical"],
          };
          await saveState("notification_settings", cfg, NOTIF_PATH);
          return sendJson(res, 200, { ok: true, config: cfg });
        } catch (err) {
          return sendJson(res, 500, { error: err.message });
        }
      }
    }

    // POST /api/settings/notifications/test — test webhook delivery
    if (req.method === "POST" && url.pathname === "/api/settings/notifications/test") {
      try {
        const NOTIF_PATH = process.env.NOTIF_SETTINGS_PATH || "/data/mcp-notification-settings.json";
        const cfg = await loadState("notification_settings", NOTIF_PATH).catch(() => null);
        if (!cfg) {
          return sendJson(res, 400, { error: "No notification settings configured" });
        }
        if (!cfg.webhookUrl) return sendJson(res, 400, { error: "No webhook URL configured" });
        const payload = {
          text: "OpenShift MCP Alert Test: This is a test notification from your MCP AI Assistant.",
          channel: cfg.channel || undefined,
        };
        const resp = await fetch(cfg.webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!resp.ok) return sendJson(res, 502, { error: `Webhook returned ${resp.status}` });
        return sendJson(res, 200, { ok: true });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // GET /stats — server runtime stats
    if (req.method === "GET" && url.pathname === "/stats") {
      return sendJson(res, 200, {
        uptime: process.uptime(),
        memory: process.memoryUsage(),
        sessions: sessions.size,
        safetyMode: getSafetyMode(),
      });
    }

    // Upgrade workflow — /api/upgrade/*
    if (req.method === "GET" && url.pathname === "/api/cluster/version") {
      const _cvCluster = url.searchParams.get("cluster");
      if (_cvCluster && _cvCluster !== "local") {
        const cached = getAgentCachedResponse(_cvCluster, "/api/cluster-info");
        if (cached) return sendJson(res, 200, { current: cached.version || "", channel: "", available: [], source: "agent-cache" });
      }
      try {
        const cv = await withClusterContext(url, () => ocpGet("/apis/config.openshift.io/v1/clusterversions/version"));
        if (cv === null) {
          if (_cvCluster) {
            const cached = getAgentCachedResponse(_cvCluster, "/api/cluster-info", { skipFreshnessCheck: true });
            if (cached) return sendJson(res, 200, { current: cached.version || "", channel: "", available: [], source: "agent-cache" });
          }
          return sendJson(res, 503, { error: "Remote cluster is not reachable", current: "", channel: "", available: [] });
        }
        const current = cv?.status?.desired?.version || cv?.status?.history?.[0]?.version || "";
        const channel = cv?.spec?.channel || "";
        const available = (cv?.status?.availableUpdates || []).map(u => u.version);
        sendJson(res, 200, { current, channel, available });
      } catch (err) {
        if (_cvCluster && _cvCluster !== "local") {
          const cached = getAgentCachedResponse(_cvCluster, "/api/cluster-info", { skipFreshnessCheck: true });
          if (cached) return sendJson(res, 200, { current: cached.version || "", channel: "", available: [], source: "agent-cache" });
        }
        sendJson(res, 200, { current: "", channel: "", available: [], error: err.message });
      }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/upgrade/analyze") {
      await handleUpgradeAnalyze(req, res);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upgrade/start") {
      await handleUpgradeStart(req, res);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/upgrade/status") {
      handleUpgradeStatus(req, res);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upgrade/dryrun") {
      await handleUpgradeDryRun(req, res);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upgrade/channel") {
      await handleUpgradeChannel(req, res);
      return;
    }

    // Node rollouts (ROL-…)
    if (url.pathname === "/api/rollouts" || url.pathname.startsWith("/api/rollouts/")) {
      const who = req.user?.name || (getAuthMode() === "none" ? "admin" : "operator");
      return await rolloutsRoute(req, res, url, who);
    }

    // Certificates: inventory, providers and renewal / procurement requests
    if (url.pathname === "/api/certs" || url.pathname.startsWith("/api/certs/")) {
      const who = req.user?.name || (getAuthMode() === "none" ? "admin" : "operator");
      return await certsRoute(req, res, url, who);
    }

    // App Deployment Agent · bring your own templates (hub records)
    if (url.pathname === "/api/app-templates" || url.pathname.startsWith("/api/app-templates/")) {
      const who = req.user?.name || (getAuthMode() === "none" ? "admin" : "operator");
      return await appTemplatesRoute(req, res, url, who);
    }

    // Upgrade impact assessments (persistent; AI Chat card and side panel)
    if (url.pathname === "/api/upgrade/assessments" || url.pathname.startsWith("/api/upgrade/assessments/")) {
      const who = req.user?.name || (getAuthMode() === "none" ? "admin" : "operator");
      return await upgradeAssessmentRoute(req, res, url, requestedCluster(url), who);
    }

    // Upgrade report download (DOCX)
    if (req.method === "GET" && url.pathname === "/api/upgrade/report") {
      try {
        const sessionId = url.searchParams.get("session");
        const type = url.searchParams.get("type") || "pre"; // "pre" or "post"
        const format = (url.searchParams.get("format") || "pdf").toLowerCase(); // "pdf" | "html"
        const { getSession } = await import("./services/upgrade-orchestrator.js");
        const session = await getSession(sessionId);
        if (!session) return sendJson(res, 404, { error: "Upgrade session not found" });

        if (format === "html") {
          const html = generateReportHTML(session, type);
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(html) });
          res.end(html);
          return;
        }
        const buffer = type === "post"
          ? await generatePostAssessmentReport(session)
          : await generatePreAssessmentReport(session);

        const filename = `TCS-Agentic-AI-${type === "post" ? "Post" : "Pre"}-Assessment-${session.cluster}-${session.targetVersion}-${Date.now()}.pdf`;
        res.writeHead(200, {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Content-Length": buffer.length,
        });
        res.end(buffer);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // Upgrade milestone notifications (polled by frontend)
    if (req.method === "GET" && url.pathname === "/api/upgrade/notifications") {
      try {
        const { listSessions, stepCheckCRStatus } = await import("./services/upgrade-orchestrator.js");
        const clusterName = url.searchParams.get("cluster") || "local";
        const allSessions = await listSessions({ limit: 50 });
        const sessions = allSessions.filter(s =>
          s.cluster === clusterName && !["completed", "failed", "cancelled", "idle"].includes(s.state)
        );
        const notifications = [];
        for (const s of sessions) {
          // If CR is submitted and has a ServiceNow sysId, auto-check approval
          if (s.state === "cr_submitted" && s.crSysId) {
            try {
              const crResult = await stepCheckCRStatus(s.id);
              notifications.push({
                sessionId: s.id,
                state: crResult.session?.state || s.state,
                fromVersion: s.fromVersion,
                targetVersion: s.targetVersion,
                crTicketId: s.crTicketId || null,
                crStatus: crResult.status || null,
                crApproval: crResult.approval || null,
              });
              continue;
            } catch {}
          }
          const lastSnapshot = s.monitoringSnapshots?.slice(-1)[0];
          notifications.push({
            sessionId: s.id,
            state: s.state,
            fromVersion: s.fromVersion,
            targetVersion: s.targetVersion,
            crTicketId: s.crTicketId || null,
            crStatus: s.crStatus || null,
            progress: lastSnapshot || null,
            preflightStatus: s.preflightReport?.overall || null,
            hasPreReport: !!s.preflightReport,
            hasPostReport: !!s.postAssessment,
          });
        }
        sendJson(res, 200, { notifications, state: sessions[0]?.state, sessionState: sessions[0]?.state });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // Upgrade history — completed/failed/cancelled sessions
    if (req.method === "GET" && url.pathname === "/api/upgrade/history") {
      try {
        const { getUpgradeHistory } = await import("./services/upgrade-orchestrator.js");
        const clusterName = url.searchParams.get("cluster") || null;
        const limit = parseInt(url.searchParams.get("limit") || "50", 10);
        const history = await getUpgradeHistory({ cluster: clusterName, limit });
        sendJson(res, 200, { history });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // Cancel an active upgrade session
    if (req.method === "POST" && url.pathname === "/api/upgrade/cancel") {
      try {
        const body = await readJsonBody(req);
        const { cancelSession } = await import("./services/upgrade-orchestrator.js");
        const session = await cancelSession(body.sessionId, body.reason || "Cancelled by user");
        sendJson(res, 200, { session, message: "Upgrade cancelled" });
      } catch (err) { sendJson(res, 400, { error: err.message }); }
      return;
    }

    // Deprecated-API consumers — who still calls this API (from APIRequestCount)
    if (req.method === "GET" && url.pathname === "/api/upgrade/api-consumers") {
      try {
        const api = url.searchParams.get("api");
        if (!api) { sendJson(res, 200, { error: "api query param (group/version) is required" }); return; }
        const out = await withClusterContext(url, async () => getDeprecatedAPIConsumers(api));
        if (out === null) { sendJson(res, 200, { error: "Selected cluster is not reachable." }); return; }
        sendJson(res, 200, out);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // GPU fleet overview — DCGM-sourced inventory / utilization / health.
    // Graceful { available:false } when the GPU Operator/DCGM isn't present.
    if (req.method === "GET" && url.pathname === "/api/dashboard/gpu") {
      try {
        const out = await withClusterContext(url, async () => getGpuOverview());
        if (out === null) { sendJson(res, 200, { available: false, reason: "cluster-unreachable", message: "Selected cluster is not reachable." }); return; }
        sendJson(res, 200, out);
      } catch (err) { sendJson(res, 200, { available: false, reason: "error", message: err.message }); }
      return;
    }

    // GPU fleet history — the sparklines under each KPI.
    if (req.method === "GET" && url.pathname === "/api/dashboard/gpu/history") {
      try {
        const hours = Math.min(48, Math.max(1, parseInt(url.searchParams.get("hours") || "6", 10)));
        const stepSec = Math.min(3600, Math.max(60, parseInt(url.searchParams.get("step") || "300", 10)));
        const out = await withClusterContext(url, async () => getGpuHistory({ hours, stepSec }));
        sendJson(res, 200, out ?? { available: false, series: {} });
      } catch (err) { sendJson(res, 200, { available: false, series: {}, error: err.message }); }
      return;
    }

    // AI migration plan for a deprecated API (grounded in its live consumers)
    if (req.method === "POST" && url.pathname === "/api/upgrade/api-migration") {
      if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.15 })) return;
      try { await handleApiMigrationAPI(req, res); }
      catch (e) { if (!res.headersSent) sendJson(res, 500, { error: e.message }); }
      if (!res.headersSent) sendJson(res, 200, { error: "Migration plan unavailable." });
      return;
    }

    // Upgrade Orchestrator API — /api/upgrade/orchestrator/<action>
    const orchMatch = url.pathname.match(/^\/api\/upgrade\/orchestrator\/(\w[\w-]*)$/);
    if (orchMatch) {
      await handleUpgradeOrchestrator(req, res, orchMatch[1]);
      return;
    }

    // ServiceNow CR status check
    if (req.method === "POST" && url.pathname === "/api/itsm/cr-status") {
      // Buffer the body so we can read it and still pass it to the handler
      const rawBody = await new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
      });
      const parsedBody = JSON.parse(rawBody.toString());
      const { ticketId: crTicketId } = parsedBody;
      // Create a wrapper so handleCRStatusCheck can still read the body
      const fakeReq = Object.create(req);
      fakeReq._body = rawBody;
      fakeReq.on = function (evt, cb) {
        if (evt === "data") { cb(rawBody); return this; }
        if (evt === "end") { cb(); return this; }
        return req.on(evt, cb);
      };
      await handleCRStatusCheck(fakeReq, res);
      // Sync CR status to tracking DB
      try {
        if (crTicketId) {
          await syncCRFromServiceNow(crTicketId);
        }
      } catch (e) {}
      return;
    }

    // ── App Change Watcher API ─────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/dashboard/app-changes") {
      const clusterName = url.searchParams.get("cluster") || "local";
      try {
        const handler = async () => {
          const ns = url.searchParams.get("namespace") || undefined;
          const namespaces = getWatchedNamespaces(clusterName);

          let discoveredNamespaces = null;
          try { discoveredNamespaces = await discoverAppNamespaces(); } catch {}

          // Scope every change record to the currently-tracked namespaces, so
          // the widget only ever shows changes for namespaces the user tracks
          // (and a removed namespace's changes disappear immediately).
          const watchedSet = new Set(namespaces);
          const log = getChangeLog(clusterName).filter(e => watchedSet.has(e.namespace));
          const filtered = ns ? log.filter(e => e.namespace === ns) : log;
          const totalChanges = filtered.length;
          const critical = filtered.filter(e => e.severity === "critical").length;
          const warning = filtered.filter(e => e.severity === "warning").length;
          const info = filtered.filter(e => e.severity === "info").length;
          const baselines = getTrackedWorkloadCount(clusterName);

          const timelineStats = getTimelineStats(clusterName);

          const changeTypeBreakdown = {};
          for (const e of filtered) {
            const t = e.changeType || "other";
            changeTypeBreakdown[t] = (changeTypeBreakdown[t] || 0) + 1;
          }

          let gitopsDrift = null;
          try {
            const driftResults = await scanGitOpsDrift();
            if (driftResults.length > 0) {
              const synced = driftResults.filter(d => !d.isDrifted).length;
              const drifted = driftResults.filter(d => d.isDrifted).length;
              const unhealthy = driftResults.filter(d => !d.isHealthy).length;
              gitopsDrift = {
                argoInstalled: true,
                totalApps: driftResults.length,
                synced, drifted, unhealthy,
                apps: driftResults.slice(0, 20).map(d => ({
                  name: d.appName,
                  targetNamespace: d.targetNamespace,
                  syncStatus: d.syncStatus,
                  healthStatus: d.healthStatus,
                  isDrifted: d.isDrifted,
                  isHealthy: d.isHealthy,
                  driftSeverity: d.driftSeverity,
                  outOfSyncCount: d.outOfSyncResources.length,
                  outOfSyncResources: d.outOfSyncResources.slice(0, 5),
                  lastSynced: d.lastSynced,
                })),
              };
            }
          } catch {}

          const history = getChangeHistory(clusterName).filter(e => watchedSet.has(e.namespace));

          let nsRecommendations = null;
          if (discoveredNamespaces) {
            try {
              nsRecommendations = scoreNamespaceRecommendations(
                discoveredNamespaces, log, Object.keys(getBaselines(clusterName))
              );
            } catch {}
          }

          let correlations = {};
          try { correlations = detectChangeCorrelations(log); } catch {}

          const namespaceHealth = {};
          for (const nsItem of namespaces) {
            try {
              const [deps, sts, pods] = await Promise.allSettled([
                ocpGet(`/apis/apps/v1/namespaces/${nsItem}/deployments`),
                ocpGet(`/apis/apps/v1/namespaces/${nsItem}/statefulsets`),
                ocpGet(`/api/v1/namespaces/${nsItem}/pods`),
              ]);
              const depCount = deps.status === "fulfilled" ? (deps.value.items || []).length : 0;
              const stsCount = sts.status === "fulfilled" ? (sts.value.items || []).length : 0;
              const podList = pods.status === "fulfilled" ? (pods.value.items || []) : [];
              const podCount = podList.length;
              const runningPods = podList.filter(p => p.status?.phase === "Running").length;
              const nsChanges = filtered.filter(e => e.namespace === nsItem);
              const nsCrit = nsChanges.filter(e => e.riskLevel === "critical" || e.riskLevel === "high").length;
              namespaceHealth[nsItem] = { deployments: depCount, statefulsets: stsCount, pods: podCount, runningPods, changes: nsChanges.length, highRiskChanges: nsCrit };
            } catch {
              namespaceHealth[nsItem] = { deployments: 0, statefulsets: 0, pods: 0, runningPods: 0, changes: 0, highRiskChanges: 0 };
            }
          }

          return {
            watchedNamespaces: namespaces,
            trackedWorkloads: baselines,
            newChanges: filtered.filter(e => !e.acknowledged).length,
            totalChanges, critical, warning, info,
            lastScanTime: getLastScanTime(clusterName),
            lastChangeTime: getLastChangeTime(clusterName),
            healthStreakMs: getHealthStreak(clusterName),
            discoveredNamespaces: discoveredNamespaces ? discoveredNamespaces.map(d => ({ namespace: d.ns, workloads: d.count, breakdown: d.breakdown || {} })) : null,
            changeTypeBreakdown,
            timelineStats,
            gitopsDrift,
            recentChanges: filtered.filter(e => !e.acknowledged).slice(0, 30).map(e => ({
              id: e.id, namespace: e.namespace, kind: e.kind, name: e.name,
              severity: e.severity, timestamp: e.timestamp,
              changeType: e.changeType || "other",
              followUp: e.followUp || false,
              followUpCount: e.followUpCount || 0,
              riskScore: e.riskScore || 0,
              riskLevel: e.riskLevel || "low",
              changedBy: e.changedBy || null,
              changeFreezeViolation: e.changeFreezeViolation || false,
              correlatedEvents: (e.correlatedEvents || []).slice(0, 5),
              aiExplanation: generateRiskExplanation(e),
              correlatedWith: correlations[e.id] || [],
              changes: e.changes.map(c => ({ field: c.field, old: c.old, new: c.new, severity: c.severity })),
              rollbackPreview: e.baseline ? {
                replicas: e.baseline.replicas,
                containers: (e.baseline.containers || []).map(c => ({ name: c.name, image: c.image, ports: c.ports })),
              } : null,
              blastRadius: e.currentSpec?.replicas || null,
            })),
            changeHistory: history.slice(0, 50),
            namespaceHealth,
            nsRecommendations,
            correlations,
          };
        };

        // The tracked-namespace list is managed on the HUB (via POST
        // /namespaces), so it is always hub-authoritative — never let a spoke's
        // cached snapshot (which has its own, usually empty, list) mask the
        // user's selection. We overlay the hub list onto every response.
        let authoritativeNs = getWatchedNamespaces(clusterName);
        // Self-heal: if memory is empty but a list was persisted (startup load
        // may have run before the API client was ready), reload it now.
        if ((!authoritativeNs || authoritativeNs.length === 0) && (clusterName === "local")) {
          try { authoritativeNs = await rehydrateTrackedNamespaces("local"); } catch {}
        }
        const authoritativeCount = getTrackedWorkloadCount(clusterName);
        const result = await withClusterContext(url, handler);
        if (result === null) {
          const cached = getAgentCachedResponse(clusterName, "/api/dashboard/app-changes", { skipFreshnessCheck: true });
          if (cached) return sendJson(res, 200, { ...cached, watchedNamespaces: authoritativeNs, trackedWorkloads: authoritativeCount });
          return sendJson(res, 200, { watchedNamespaces: authoritativeNs, trackedWorkloads: authoritativeCount, newChanges: 0, totalChanges: 0, critical: 0, warning: 0, info: 0, recentChanges: [], discoveredNamespaces: null, changeHistory: [] });
        }
        // Even on the happy path, guarantee the tracked list reflects the hub.
        if (result && typeof result === "object" && (!result.watchedNamespaces || result.watchedNamespaces.length === 0) && authoritativeNs.length > 0) {
          result.watchedNamespaces = authoritativeNs;
          result.trackedWorkloads = authoritativeCount;
        }
        sendJson(res, 200, result);
      } catch (err) {
        console.error("[app-changes] GET handler error:", err.message);
        sendJson(res, 200, { watchedNamespaces: getWatchedNamespaces(clusterName), trackedWorkloads: 0, newChanges: 0, totalChanges: 0, critical: 0, warning: 0, info: 0, recentChanges: [], error: err.message });
      }
      return;
    }

    // ── App Change Watcher — Auto-discover + Watch ──────────────────
    if (req.method === "POST" && url.pathname === "/api/dashboard/app-changes/discover") {
      const _acCluster = url.searchParams.get("cluster") || "local";
      try {
        const result = await withClusterContext(url, () => autoDiscoverAndWatch(_acCluster));
        if (result === null) return sendJson(res, 200, { discovered: 0, added: 0, total: 0, namespaces: [] });
        sendJson(res, 200, {
          discovered: result.discovered,
          added: result.added,
          total: result.total,
          namespaces: result.namespaces.map(d => ({ namespace: d.ns, workloads: d.count })),
        });
      } catch (err) {
        sendJson(res, 200, { discovered: 0, added: 0, total: 0, namespaces: [], error: err.message });
      }
      return;
    }

    // ── App Change Watcher — Namespace management ─────────────────
    if (req.method === "POST" && url.pathname === "/api/dashboard/app-changes/namespaces") {
      const _acCluster = url.searchParams.get("cluster") || "local";
      try {
        const body = await readJsonBody(req);
        const action = body.action;
        const nsList = body.namespaces || [];
        if (action === "add" && nsList.length > 0) {
          await addNamespaces(nsList, _acCluster);
          console.log(`[app-changes] Added namespaces for cluster "${_acCluster}":`, nsList);
          initNamespaceBaselines(nsList, _acCluster).catch(e =>
            console.warn("[app-watcher] Background baseline init error:", e.message)
          );
          sendJson(res, 200, {
            watchedNamespaces: getWatchedNamespaces(_acCluster),
            trackedWorkloads: getTrackedWorkloadCount(_acCluster),
            baselineStatus: "initializing",
          });
        } else if (action === "remove" && nsList.length > 0) {
          await removeNamespaces(nsList, _acCluster);
          console.log(`[app-changes] Removed namespaces for cluster "${_acCluster}":`, nsList);
          sendJson(res, 200, {
            watchedNamespaces: getWatchedNamespaces(_acCluster),
            trackedWorkloads: getTrackedWorkloadCount(_acCluster),
          });
        } else {
          sendJson(res, 200, {
            watchedNamespaces: getWatchedNamespaces(_acCluster),
            trackedWorkloads: getTrackedWorkloadCount(_acCluster),
          });
        }
      } catch (err) {
        console.error("[app-changes] Namespace management error:", err.message);
        sendJson(res, 200, { watchedNamespaces: getWatchedNamespaces(_acCluster), error: err.message });
      }
      return;
    }

    // ── App Change Watcher — Force scan now ────────────────────────
    if (req.method === "POST" && url.pathname === "/api/dashboard/app-changes/scan") {
      const _acCluster = url.searchParams.get("cluster") || "local";
      try {
        const [workloadChanges, configChanges] = await Promise.allSettled([
          scanForChanges(_acCluster),
          scanConfigChanges(_acCluster),
        ]);
        const wc = workloadChanges.status === "fulfilled" ? workloadChanges.value : [];
        const cc = configChanges.status === "fulfilled" ? configChanges.value : [];
        const log = getChangeLog(_acCluster).filter(e => !e.acknowledged);
        sendJson(res, 200, {
          scanned: true,
          newChanges: wc.length + cc.length,
          pendingChanges: log.length,
          timestamp: new Date().toISOString(),
        });
      } catch (err) {
        sendJson(res, 200, { scanned: false, newChanges: 0, pendingChanges: 0, error: err.message });
      }
      return;
    }

    // ── App Change Watcher — Reset baselines ─────────────────────
    if (req.method === "POST" && url.pathname === "/api/dashboard/app-changes/reset-baselines") {
      const _acCluster = url.searchParams.get("cluster") || "local";
      try {
        const result = await withClusterContext(url, async () => {
          const ns = getWatchedNamespaces(_acCluster);
          await initNamespaceBaselines(ns, _acCluster);
          return {
            reset: true,
            namespaces: ns.length,
            baselines: Object.keys(getBaselines(_acCluster)).length,
          };
        });
        sendJson(res, 200, result || { reset: false });
      } catch (err) {
        sendJson(res, 200, { reset: false, error: err.message });
      }
      return;
    }

    // ── App Change Watcher — Change actions (agree/dismiss/ack) ────
    if (req.method === "POST" && url.pathname === "/api/dashboard/app-changes/action") {
      const _acCluster = url.searchParams.get("cluster") || "local";
      try {
        const body = await readJsonBody(req);
        const { changeId, action } = body;
        if (!changeId || !action) {
          sendJson(res, 400, { found: false, error: "Missing changeId or action" });
          return;
        }
        let result;
        if (action === "agree") {
          result = await agreeChange(changeId, _acCluster);
        } else if (action === "acknowledge") {
          result = await acknowledgeChange(changeId, _acCluster);
        } else if (action === "dismiss") {
          result = await dismissChange(changeId, _acCluster);
        } else {
          result = { found: false, error: "Unknown action. Use: agree, dismiss, acknowledge" };
        }
        if (!result || !result.found) {
          sendJson(res, 404, result || { found: false, error: "Change not found" });
        } else if (result.error) {
          sendJson(res, 500, result);
        } else {
          sendJson(res, 200, result);
        }
      } catch (err) {
        console.error(`[app-changes] action error:`, err.message);
        sendJson(res, 500, { found: false, error: err.message });
      }
      return;
    }

    // ── App Change Watcher — AI impact analysis ────────────────────
    if (req.method === "POST" && url.pathname === "/api/dashboard/app-changes/analyze") {
      const _acCluster = url.searchParams.get("cluster") || "local";
      try {
        const body = await readJsonBody(req);
        const { changeId } = body;
        if (!changeId) { sendJson(res, 400, { error: "Missing changeId" }); return; }
        const result = await analyzeChangeImpact(changeId, _acCluster);
        sendJson(res, result.error ? 500 : 200, result);
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // ── App Change Watcher — Bulk actions ──────────────────────────
    if (req.method === "POST" && url.pathname === "/api/dashboard/app-changes/bulk-action") {
      const _acCluster = url.searchParams.get("cluster") || "local";
      try {
        const body = await readJsonBody(req);
        const { action, filter } = body;
        if (!action) { sendJson(res, 400, { error: "Missing action" }); return; }
        const result = await withClusterContext(url, async () => {
          return await bulkAction(action, filter || {}, _acCluster);
        });
        sendJson(res, result?.error ? 500 : 200, result || { error: "Agent offline" });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // ── App Change Watcher — Workload timeline ─────────────────────
    if (req.method === "GET" && url.pathname === "/api/dashboard/app-changes/timeline") {
      const _acCluster = url.searchParams.get("cluster") || "local";
      const ns = url.searchParams.get("namespace");
      const kind = url.searchParams.get("kind");
      const name = url.searchParams.get("name");
      if (!ns || !kind || !name) { sendJson(res, 400, { error: "Missing namespace, kind, or name" }); return; }
      const result = getWorkloadTimeline(ns, kind, name, _acCluster);
      sendJson(res, 200, result);
      return;
    }

    // ── App Change Watcher — Workload listing ──────────────────────
    if (req.method === "GET" && url.pathname === "/api/dashboard/app-changes/workloads") {
      const _acCluster = url.searchParams.get("cluster") || "local";
      try {
        const result = await withClusterContext(url, async () => {
          const byNs = getWorkloadsByNamespace(_acCluster);
          return {
            namespaces: Object.entries(byNs).map(([ns, wl]) => ({
              namespace: ns,
              workloads: wl,
              count: wl.length,
            })).sort((a, b) => b.count - a.count),
            total: Object.values(byNs).reduce((s, wl) => s + wl.length, 0),
          };
        });
        sendJson(res, 200, result || { namespaces: [], total: 0, error: "Agent offline" });
      } catch (err) {
        sendJson(res, 200, { namespaces: [], total: 0, error: err.message });
      }
      return;
    }

    // ── Image Vulnerability Scanner API ──────────────────────────────
    // Merge the hub's own image-vuln scan with connected spokes' cached
    // snapshots into one fleet-wide view. Additive; only used when
    // FLEET_SCAN_ENABLED. Reuses the agent cache — no new remote scan calls.
    const buildFleetImageVulns = (localData) => {
      const clusters = [];
      const seen = new Set();
      const merged = [];
      const addFrom = (clusterName, d) => {
        if (!d || d.available === false) return;
        let c = 0, h = 0, m = 0, l = 0, imgs = 0;
        for (const img of (d.topImages || [])) {
          const key = `${clusterName}::${img.fullImage || img.image}`;
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push({ ...img, cluster: clusterName });
          c += img.critical || 0; h += img.high || 0; m += img.medium || 0; l += img.low || 0; imgs++;
        }
        clusters.push({
          cluster: clusterName, images: imgs,
          critical: c, high: h, medium: m, low: l,
          grade: d.grade || "?", scannerType: d.scannerType || "unknown",
        });
      };
      addFrom(HUB_CLUSTER_NAME, localData);
      for (const [name] of _connectedAgents) {
        const cached = getAgentCachedResponse(name, "/api/dashboard/image-vulns", { skipFreshnessCheck: true });
        if (cached) addFrom(name, cached);
      }
      merged.sort((a, b) => (b.critical * 100 + b.high * 10 + b.medium) - (a.critical * 100 + a.high * 10 + a.medium));
      const t = merged.reduce((s, i) => ({
        critical: s.critical + (i.critical || 0), high: s.high + (i.high || 0),
        medium: s.medium + (i.medium || 0), low: s.low + (i.low || 0),
        fixable: s.fixable + (i.fixable || 0), total: s.total + (i.total || 0),
      }), { critical: 0, high: 0, medium: 0, low: 0, fixable: 0, total: 0 });
      return {
        ...localData,
        fleet: { enabled: true, totalClusters: clusters.length, clusters },
        totalImages: merged.length,
        totalVulns: t.total, critical: t.critical, high: t.high, medium: t.medium, low: t.low, fixable: t.fixable,
        topImages: merged.slice(0, 30),
      };
    };

    // ── Settings → Private AI → Cluster access: direct API access to the GPU cluster ──
    // Given as three values or as a kubeconfig. /test connects and reports who
    // the token is, whether it is cluster-admin and when it expires; saving
    // runs the same check first. The token itself never goes back to the browser.
    if (url.pathname === "/api/private-ai/cluster-access" || url.pathname === "/api/private-ai/cluster-access/test") {
      const PS = await import("./services/private-ai/settings.js");
      const AX = await import("./services/private-ai/access.js");
      const actor = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Connecting a cluster needs the Admin role" });
      if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.3 })) return;
      try {
        const body = req.method === "DELETE" ? {} : await readJsonBody(req).catch(() => ({}));
        const cluster = String(body.cluster || url.searchParams.get("cluster") || "");
        if (req.method === "DELETE") {
          const out = await PS.removeClusterAccess(cluster);
          logAuditTrailEvent({ type: "config_change", severity: "info", source: "private-ai-settings", username: actor, title: `Private AI: direct access to ${cluster} removed`, details: {} }).catch(() => {});
          return sendJson(res, 200, out);
        }
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        let input = body, kube = null;
        if (body.kubeconfig) {
          kube = AX.parseKubeconfig(body.kubeconfig, body.context || null);
          input = { apiUrl: kube.apiUrl, token: kube.token, caCert: body.caCert || kube.caCert };
        }
        // An admin login from a kubeconfig (a certificate one always, a token one
        // when asked) is not kept: the hub uses it once to create limited access
        // that expires, and saves only that. Never logged, never stored.
        if (kube && (kube.auth === "certificate" || body.setupLimited === true)) {
          const BS = await import("./services/private-ai/bootstrap.js");
          const login = { apiUrl: kube.apiUrl, caCert: body.caCert || kube.caCert, token: kube.token || null, clientCert: kube.clientCert || null, clientKey: kube.clientKey || null };
          if (!/^https:\/\//.test(login.apiUrl)) return sendJson(res, 400, { error: "The kubeconfig's server must be https://" });
          const ctx = { contexts: kube.contexts, context: kube.context, notes: kube.notes, certificateLogin: kube.auth === "certificate" };
          let who;
          try { who = await AX.inspectAccess(login); }
          catch (e) { return sendJson(res, 200, { ok: false, message: AX.explainFailure(e), ...ctx }); }
          const hours = Math.min(720, Math.max(1, Math.round(Number(body.durationHours) || 72)));
          if (url.pathname.endsWith("/test") || body.setupLimited !== true) {
            return sendJson(res, 200, { ok: true, setupOffer: true, identity: who.identity, kind: who.kind, clusterAdmin: who.clusterAdmin, version: who.version, ...ctx,
              message: `Connected to ${cluster} (OpenShift ${who.version}) as ${who.identity || "this login"}. ${kube.auth === "certificate" ? "A certificate login is not kept: " : ""}the hub will use it once to set up limited access that expires in ${hours} h, then forget it.` });
          }
          let setup;
          try { setup = await BS.setupLimitedAccess(login, { durationHours: hours }); }
          catch (e) { return sendJson(res, 200, { ok: false, message: `Setup failed: ${AX.explainFailure(e).replace(/^Could not connect: /, "")}`, ...ctx }); }
          const a = PS.validateAccess({ apiUrl: login.apiUrl, token: setup.token, caCert: login.caCert });
          let info;
          try { info = await AX.inspectAccess(a); }
          catch (e) { return sendJson(res, 200, { ok: false, message: `Limited access was created but does not work yet: ${AX.explainFailure(e)}`, ...ctx }); }
          if (!info.expiresAt && setup.expiresAt) info.expiresAt = setup.expiresAt;
          const out = await PS.saveClusterAccess(cluster, a, { actor, info, source: "kubeconfig-setup" });
          logAuditTrailEvent({ type: "config_change", severity: "info", source: "private-ai-settings", username: actor,
            title: `Private AI: limited access to ${cluster} set up with ${who.identity || "an admin login"}'s ${kube.auth === "certificate" ? "certificate" : "login"} (not stored)`,
            details: { apiUrl: a.apiUrl, applied: setup.applied, expiresAt: info.expiresAt, hours, storage: out.storage } }).catch(() => {});
          return sendJson(res, 200, { ok: true, message: `Limited access to ${cluster} set up and saved (demo app deployed). The ${kube.auth === "certificate" ? "certificate" : "login"} you uploaded was not kept.`,
            ...info, expiry: AX.expiryText(info.expiresAt), apiUrl: a.apiUrl, applied: setup.applied, ...ctx, ...out });
        }
        const a = PS.validateAccess(input);
        let info;
        try { info = await AX.inspectAccess(a); }
        catch (e) { return sendJson(res, 200, { ok: false, message: AX.explainFailure(e), contexts: kube?.contexts, context: kube?.context, notes: kube?.notes }); }
        const facts = { ...info, expiry: AX.expiryText(info.expiresAt), apiUrl: a.apiUrl, contexts: kube?.contexts, context: kube?.context, notes: kube?.notes || [] };
        if (url.pathname.endsWith("/test")) return sendJson(res, 200, { ok: true, message: `Connected to ${cluster || "the cluster"} (OpenShift ${info.version})`, ...facts });
        if (info.clusterAdmin && body.acknowledgeAdmin !== true) {
          return sendJson(res, 200, { ok: false, needsAck: true, message: `This login has cluster-admin rights on ${cluster}. Confirm below to use it anyway, or use limited access instead.`, ...facts });
        }
        const out = await PS.saveClusterAccess(cluster, a, { actor, info, source: kube ? "kubeconfig" : "token" });
        logAuditTrailEvent({ type: "config_change", severity: info.clusterAdmin ? "warning" : "info", source: "private-ai-settings", username: actor,
          title: `Private AI: direct access to ${cluster} saved (${info.kind}${info.identity ? " " + info.identity : ""}${info.clusterAdmin ? ", cluster-admin" : ""})`,
          details: { apiUrl: out.apiUrl, customCa: out.customCa, from: kube ? "kubeconfig" : "token", expiresAt: info.expiresAt, permanent: info.permanent, storage: out.storage } }).catch(() => {});
        return sendJson(res, 200, { ok: true, message: `Connected to ${cluster} (OpenShift ${info.version}) and saved`, ...facts, ...out });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }

    // ── Cluster display names (cluster cards). The ID stays the key everywhere else. ──
    if (url.pathname === "/api/cluster-labels") {
      const CL = await import("./services/cluster-labels.js");
      if (req.method === "GET") return sendJson(res, 200, { labels: CL.clusterLabels() });
      if (req.method !== "PUT") return sendJson(res, 405, { error: "Method not allowed" });
      if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Renaming a cluster needs the Admin role" });
      if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.3 })) return;
      const actor = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      try {
        const body = await readJsonBody(req).catch(() => ({}));
        const before = CL.clusterLabels()[body.cluster] || null;
        const out = await CL.setClusterLabel(body.cluster, body.label ?? "");
        if (before !== out.label) logAuditTrailEvent({ type: "config_change", severity: "info", source: "cluster-labels", username: actor,
          title: out.label ? `Cluster ${out.cluster} shown as "${out.label}"` : `Cluster ${out.cluster} display name cleared`,
          details: { before, after: out.label, storage: out.storage } }).catch(() => {});
        return sendJson(res, 200, { ok: true, ...out, labels: CL.clusterLabels() });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }

    // ── Settings → Private AI: the switches and their live prerequisites ──
    if (url.pathname === "/api/private-ai/settings") {
      const PS = await import("./services/private-ai/settings.js");
      const CC = await import("./services/private-ai/command-center.js");
      const actor = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      const canManage = checkPermission(req, "manage");
      try {
        if (req.method === "GET") {
          const cluster = url.searchParams.get("cluster") || PS.effectiveSettings().cluster;
          return sendJson(res, 200, { settings: PS.effectiveSettings(), prerequisites: await CC.prerequisites({ cluster }), access: PS.clusterAccessSummary(cluster), you: { canManage } });
        }
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        if (!canManage) return sendJson(res, 403, { error: "Changing Private AI settings needs the Admin role" });
        if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.3 })) return;
        const body = await readJsonBody(req).catch(() => ({}));
        const before = PS.effectiveSettings();
        const cluster = typeof body.cluster === "string" ? body.cluster : before.cluster;
        const want = { ...before, ...Object.fromEntries(["commandCenter", "banner", "routeChat"].filter((k) => typeof body[k] === "boolean").map((k) => [k, body[k]])) };
        if (want.banner && !want.commandCenter) return sendJson(res, 409, { error: "Turn the Private AI Factory on before the banner" });
        if (want.routeChat && !before.routeChat) {
          const pre = await CC.prerequisites({ cluster });
          if (!pre.models.chatReady) return sendJson(res, 409, { error: "No on-prem chat model is answering yet — AI Chat would stop working", prerequisites: pre });
        }
        // Switching the Command Center off also gives the platform its internet back.
        if (before.commandCenter && !want.commandCenter) {
          const eg = await CC.egressStatus();
          if (eg.blocked) await CC.setEgress(false).catch(() => {});
        }
        const saved = await PS.savePrivateAiSettings({ commandCenter: want.commandCenter, banner: want.commandCenter && want.banner, routeChat: want.routeChat,
          ...(cluster !== before.cluster ? { cluster } : {}), ...(typeof body.demoTabs === "string" && body.demoTabs !== before.demoTabs ? { demoTabs: body.demoTabs } : {}) }, { actor });
        const changed = ["commandCenter", "banner", "routeChat", "cluster", "demoTabs"].filter((k) => before[k] !== saved[k]);
        if (changed.length) logAuditTrailEvent({ type: "config_change", severity: "info", source: "private-ai-settings", username: actor,
          title: `Private AI settings: ${changed.map((k) => `${{ commandCenter: "Private AI Factory", banner: "dashboard banner", routeChat: "AI Chat on-prem routing", cluster: "GPU cluster", demoTabs: "demo tabs" }[k]} ${k === "cluster" || k === "demoTabs" ? saved[k] : saved[k] ? "on" : "off"}`).join(", ")}`,
          details: { before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, saved[k]])), storage: saved.storage } }).catch(() => {});
        return sendJson(res, 200, { settings: saved });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }

    // ── Private AI Operations Center (services/private-ai/) ──
    // Off unless switched on (Settings → Private AI, or PRIVATE_AI_OPS=true):
    // the launchers ask /api/command-center first and stay hidden when it says disabled.
    // Products in this installation (the launcher and the product switcher).
    // PRODUCT_AGENTIC_OPS / PRODUCT_PRIVATE_AI = false hides a product that is
    // not licensed; aiOn says whether Private AI is switched on in Settings.
    // The launcher's figures, kept ready on the hub (refreshed in the
    // background every 30 s) so the launcher shows them instantly after login
    // instead of waiting on live cluster and GPU reads.
    if (req.method === "GET" && url.pathname === "/api/products/summary") {
      return sendJson(res, 200, await launcherSummary({ fresh: url.searchParams.get("refresh") === "true" }));
    }
    if (req.method === "GET" && url.pathname === "/api/products") {
      let aiOn = null;
      try { aiOn = (await import("./services/private-ai/command-center.js")).commandCenterEnabled(); } catch { /* optional */ }
      const off = (v) => String(v ?? "").toLowerCase() === "false";
      return sendJson(res, 200, { ops: !off(process.env.PRODUCT_AGENTIC_OPS), ai: !off(process.env.PRODUCT_PRIVATE_AI), aiOn, mcp: { sse: "/sse", message: "/message" } });
    }
    if (url.pathname === "/api/command-center" || url.pathname.startsWith("/api/command-center/") || url.pathname === "/api/private-ai/traffic") {
      _ccBusyAt = Date.now();   // the Private AI page has priority over the launcher's read
      const CC = await import("./services/private-ai/command-center.js");
      // The GPU cluster chosen in Settings → Private AI, unless the request names one.
      const cluster = url.searchParams.get("cluster") || (await import("./services/private-ai/settings.js")).effectiveSettings().cluster;
      const actor = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      try {
        if (req.method === "GET" && url.pathname === "/api/private-ai/traffic") {
          const R = await import("./services/private-ai/router.js");
          const n = Math.min(100, Number(url.searchParams.get("limit")) || 20);
          return sendJson(res, 200, { log: R.trafficLog(n, { conversationId: url.searchParams.get("conversationId") }), counts: R.trafficCounts() });
        }
        if (req.method === "GET" && url.pathname === "/api/command-center") {
          if (!CC.commandCenterEnabled()) return sendJson(res, 200, { enabled: false });
          return sendJson(res, 200, await CC.commandCenterState({ cluster }));
        }
        if (req.method === "GET" && (url.pathname === "/api/command-center/factory" || url.pathname === "/api/command-center/evidence")) {
          if (!CC.commandCenterEnabled()) return sendJson(res, 404, { error: "The Private AI Factory is switched off (Settings → Private AI)" });
          const FY = await import("./services/private-ai/factory.js");
          const since = CC.sessionSince();
          if (url.pathname === "/api/command-center/factory") {
            const PST = await import("./services/private-ai/persist.js");
            return sendJson(res, 200, { ...(await FY.factoryState({ cluster, since })), persist: PST.persistStatus() });
          }
          const FL = await import("./services/private-ai/fleet.js");
          const [state, factory, fleet] = await Promise.all([CC.commandCenterState({ cluster }), FY.factoryState({ cluster, since }), FY.fleetWithHealth(FL).catch(() => null)]);
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: "Private AI Factory evidence pack exported", details: { cluster }, username: actor, source: "command-center" }).catch(() => {});
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" });
          return res.end(FY.evidenceHtml({ state, factory, fleet, actor, cluster }));
        }
        if (req.method === "GET" && url.pathname === "/api/command-center/catalogue") {
          if (!CC.commandCenterEnabled()) return sendJson(res, 404, { error: "The Private AI Factory is switched off (Settings → Private AI)" });
          const CAT = await import("./services/private-ai/catalogue.js");
          return sendJson(res, 200, { ...(await CAT.catalogueState({ cluster, since: CC.sessionSince() })), you: { canManage: checkPermission(req, "manage") } });
        }
        if (req.method === "GET" && url.pathname === "/api/command-center/usage") {
          if (!CC.commandCenterEnabled()) return sendJson(res, 404, { error: "The Private AI Factory is switched off (Settings → Private AI)" });
          const R = await import("./services/private-ai/router.js");
          const price = Number(process.env.PRIVATE_AI_CLOUD_PRICE_PER_MTOK) > 0 ? Number(process.env.PRIVATE_AI_CLOUD_PRICE_PER_MTOK) : 5;
          // Questions in the request list are masked by the router before they are kept.
          const PST = await import("./services/private-ai/persist.js");
          return sendJson(res, 200, { ...R.usage(), pricePerMTok: price, requests: R.trafficLog(300).map(({ _counted, ...d }) => d), persist: PST.persistStatus(), you: { canManage: checkPermission(req, "manage") } });
        }
        if (req.method === "GET" && url.pathname === "/api/command-center/autosleep") {
          const AS = await import("./services/private-ai/autosleep.js");
          return sendJson(res, 200, { ...AS.status(), you: { canManage: checkPermission(req, "manage") } });
        }
        if (req.method === "GET" && url.pathname === "/api/command-center/fleet") {
          if (!CC.commandCenterEnabled()) return sendJson(res, 404, { error: "The Private AI Factory is switched off (Settings → Private AI)" });
          const FY = await import("./services/private-ai/factory.js");
          const FL = await import("./services/private-ai/fleet.js");
          return sendJson(res, 200, { ...(await FY.fleetWithHealth(FL)), you: { canManage: checkPermission(req, "manage") } });
        }
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        if (!CC.commandCenterEnabled()) return sendJson(res, 404, { error: "The Private AI Factory is switched off (Settings → Private AI)" });
        if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Private AI Factory actions need the Operator or Admin role" });
        if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.3 })) return;
        const body = await readJsonBody(req).catch(() => ({}));
        const SC = await import("./services/private-ai/scenario.js");
        const VB = await import("./services/private-ai/vm-batch.js");
        const audit = (title, details) => logAuditTrailEvent({ type: "action_taken", severity: "info", title, details, username: actor, source: "command-center" }).catch(() => {});
        switch (url.pathname) {
          case "/api/command-center/session/start": audit("Private AI Factory session started", {}); (await import("./services/private-ai/factory.js")).resetFactory(); return sendJson(res, 200, CC.startSession());
          case "/api/command-center/compare": {
            const FY = await import("./services/private-ai/factory.js");
            const out = await FY.compare(body.question);
            audit("Side-by-side model comparison", { models: out.answers.map((a) => a.model) });
            return sendJson(res, 200, out);
          }
          case "/api/command-center/fleet/discover":
          case "/api/command-center/fleet/policy":
          case "/api/command-center/fleet/mode":
          case "/api/command-center/fleet/forget": {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Changing the GPU fleet needs the Admin role" });
            const FL = await import("./services/private-ai/fleet.js");
            const c = typeof body.cluster === "string" ? body.cluster : cluster;
            if (url.pathname.endsWith("/discover")) {
              const out = await FL.discoverModels(c, { actor });
              audit(`Models discovered on ${c}: ${out.models.map((m) => m.model).join(", ") || "none"}`, { cluster: c, storage: out.storage });
              return sendJson(res, 200, out);
            }
            if (url.pathname.endsWith("/policy")) {
              const out = await FL.setClusterPolicy(c, body);
              audit(`AI routing policy for ${c}: ${out.policy.routing ? "answers" : "no answers"}, sensitive data ${out.policy.sensitive ? "allowed" : "not allowed"}${out.policy.region ? `, region ${out.policy.region}` : ""}`, { cluster: c, ...out.policy });
              return sendJson(res, 200, out);
            }
            if (url.pathname.endsWith("/mode")) {
              const out = await FL.setRoutingMode(body.mode);
              audit(`AI routing across GPU clusters: ${out.mode}`, out);
              return sendJson(res, 200, out);
            }
            const out = await FL.forgetCluster(c);
            audit(`GPU cluster ${c} removed from the AI fleet`, { cluster: c });
            return sendJson(res, 200, out);
          }
          case "/api/command-center/catalogue/cancel": {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Cancelling a deploy needs the Admin role" });
            const CAT = await import("./services/private-ai/catalogue.js");
            const out = await CAT.cancelDeploy({ cluster, id: String(body.id || ""), actor });
            audit(`Model ${out.id} deployment cancelled on ${cluster}`, out);
            return sendJson(res, 200, out);
          }
          case "/api/command-center/catalogue/deploy":
          case "/api/command-center/catalogue/image": {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Deploying models and choosing their source needs the Admin role" });
            const CAT = await import("./services/private-ai/catalogue.js");
            if (url.pathname.endsWith("/image")) {
              const out = await CAT.setCatalogImage(String(body.id || ""), body.oci, { actor });
              audit(out.source.kind === "oci" ? `Model ${out.id} set to the OpenShift AI catalog image ${out.source.uri}` : `Model ${out.id} back to its Hugging Face source`, { id: out.id });
              return sendJson(res, 200, out);
            }
            const out = await CAT.deployModel({ cluster, id: String(body.id || ""), node: typeof body.node === "string" ? body.node : null, actor, since: CC.sessionSince() });
            audit(`Model ${out.id} deployment started on ${cluster} (${String(out.node).split(".")[0]})`, out);
            return sendJson(res, 200, out);
          }
          case "/api/command-center/autosleep":
          case "/api/command-center/autosleep/wake": {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Auto-sleep needs the Admin role" });
            const AS = await import("./services/private-ai/autosleep.js");
            if (url.pathname.endsWith("/wake")) {
              const w = await AS.wakeNow(String(body.cluster || cluster), String(body.model || ""));
              audit(`Auto-sleep: ${body.model} started by hand`, { model: body.model });
              return sendJson(res, 200, w);
            }
            const out = AS.setPolicy({ cluster: body.cluster || null, model: String(body.model || ""), enabled: body.enabled, idleMin: body.idleMin, alwaysOn: body.alwaysOn, keepAwake: body.keepAwake }, actor);
            // A stopped model the fleet has not recorded yet (stopped before discovery kept stopped
            // models): find it, so the router can wake it.
            const FLm = await import("./services/private-ai/fleet.js");
            if (!FLm.fleetModels().some((m) => m.cluster === out.cluster && m.model === out.model)) await FLm.discoverModels(out.cluster, { actor }).catch(() => {});
            audit(`Auto-sleep for ${out.model}: ${out.policy.alwaysOn ? "always on" : out.policy.enabled ? `sleeps after ${out.policy.idleMin} min idle` : "off"}`, out);
            return sendJson(res, 200, out);
          }
          case "/api/command-center/usage/reset": {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Resetting the usage record needs the Admin role" });
            const R = await import("./services/private-ai/router.js");
            R.resetUsage();
            audit("Private AI usage record reset", {});
            return sendJson(res, 200, R.usage());
          }
          case "/api/command-center/model/test": {
            const FY = await import("./services/private-ai/factory.js");
            const out = await FY.testModel(String(body.name || ""));
            audit(`Model test: ${out.model} ${out.ok ? `answered in ${out.ms} ms` : `failed (${out.error})`}`, { model: out.model });
            return sendJson(res, 200, out);
          }
          case "/api/command-center/model": {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Starting or stopping a model needs the Admin role" });
            const FY = await import("./services/private-ai/factory.js");
            const out = await FY.setModelRunning({ cluster, name: body.name, run: body.run === true });
            await (await import("./services/private-ai/fleet.js")).markStopped(cluster, out.name, !out.running).catch(() => {});
            audit(`Model ${out.name} ${out.running ? "started" : "stopped"} on ${cluster}`, { model: out.name });
            return sendJson(res, 200, out);
          }
          case "/api/command-center/egress": {
            const out = await CC.setEgress(body.block === true);
            audit(`Internet egress ${out.blocked ? "blocked" : "restored"} for the platform`, { policy: out.policy, namespace: out.namespace });
            return sendJson(res, 200, out);
          }
          case "/api/command-center/scenario/inject": audit("Scenario: bad release injected", { namespace: SC.NS }); return sendJson(res, 200, await SC.injectFault({ cluster, actor }));
          case "/api/command-center/scenario/reset": audit("Scenario: reset", { namespace: SC.NS }); return sendJson(res, 200, await SC.resetScenario({ cluster, actor }));
          case "/api/command-center/incident/approve": {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Approving a production fix needs the Admin role" });
            const { approveSession } = await import("./services/incident-orchestrator.js");
            return sendJson(res, 200, await privateAiRun(cluster, () => approveSession(body.sessionId, { actor })));
          }
          case "/api/command-center/vm-assessment": {
            let vms = null;
            if (body.csv) { const mc = await import("./services/machine-csv.js"); vms = mc.parseMachineCsv(String(body.csv)).vms || []; }
            const out = VB.startBatch({ vms: Array.isArray(vms) ? vms : null, sample: !body.csv, count: body.count, actor });
            audit(`VM estate assessment started (${out.synthetic ? "synthetic sample" : "uploaded inventory"})`, { total: out.total });
            return sendJson(res, 200, out);
          }
          default: return sendJson(res, 404, { error: "Not found" });
        }
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }

    // ── Vulnerability remediation workflow (services/remediation/) ──
    // Triage → plan → pre-deploy gate → PR/MR + change request → approval →
    // GitOps or approved rollout with automatic rollback → verified → closed.
    if (url.pathname === "/api/remediation" || url.pathname.startsWith("/api/remediation/")) {
      const W = await import("./services/remediation/workflow.js");
      const actor = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      const canWrite = checkPermission(req, "write");
      const isAdmin = checkPermission(req, "manage");
      const cluster = url.searchParams.get("cluster") || "local";
      const fail = (e) => sendJson(res, e.status || 500, { error: e.message });
      try {
        if (req.method === "GET" && url.pathname === "/api/remediation") {
          return sendJson(res, 200, { records: await W.list({ cluster }), policy: W.policySummary(), you: { name: actor, canWrite, isAdmin } });
        }
        const m = url.pathname.match(/^\/api\/remediation\/(REM-[0-9A-F-]+)(?:\/([a-z-]+))?$/i);
        if (req.method === "GET" && m && !m[2]) return sendJson(res, 200, await W.get(m[1]));
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        if (!canWrite) return sendJson(res, 403, { error: "Remediation actions need the Operator or Admin role" });
        if (enforceRateLimit(req, res, { burst: 20, refillPerSec: 0.5 })) return;
        const body = await readJsonBody(req).catch(() => ({}));
        if (url.pathname === "/api/remediation") {
          const scan = await remediationScanFor(cluster, body.namespace, body.image);
          return sendJson(res, 201, await W.create({ cluster, namespace: body.namespace, image: body.image, scan, actor }));
        }
        if (!m) return sendJson(res, 404, { error: "Not found" });
        const [, id, action] = m;
        const act = {
          target: () => W.setTarget(id, body, actor),
          gate: () => W.runGate(id, actor),
          preview: () => W.previewChange(id),
          change: () => W.raiseChange(id, { window: body.window }, actor),
          approve: () => W.approve(id, body, actor, { isAdmin }),
          deploy: () => W.deploy(id, actor),
          exception: () => W.acceptRisk(id, body, actor, { isAdmin }),
          cancel: () => W.cancel(id, body, actor),
          rollback: () => W.rollback(id, actor, body.reason || "manual rollback"),
          promote: () => W.promote(id, { cluster: body.cluster || cluster, namespace: body.namespace }, actor, { scanFor: remediationScanFor }),
          refresh: async () => { await W.tick(); return W.get(id); },
          candidates: () => W.refreshCandidates(id),
        }[action];
        if (!act) return sendJson(res, 404, { error: `Unknown action ${action}` });
        const out = await act();
        return sendJson(res, 200, out);
      } catch (e) { return fail(e); }
    }

    // VM Guard (services/vm-guard.js). A spoke cluster's request is answered by
    // its own agent (spoke proxy above), which watches that cluster as "local".
    if (url.pathname === "/api/vm-guard" || url.pathname.startsWith("/api/vm-guard/")) {
      const VG = await import("./services/vm-guard.js");
      const vgCluster = MCP_MODE === "spoke" ? "local" : (url.searchParams.get("cluster") || "local");
      const actor = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      try {
        if (req.method === "GET" && url.pathname === "/api/vm-guard") {
          const out = await VG.summary(vgCluster, { force: url.searchParams.get("refresh") === "true" });
          return sendJson(res, 200, { ...out, you: { canManage: checkPermission(req, "manage") } });
        }
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        if (url.pathname === "/api/vm-guard/ticket") {
          // A ServiceNow incident for one VM, raised from the hub. One open ticket per VM:
          // a second request returns the open one instead of a duplicate.
          if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Raising tickets needs the Operator or Admin role" });
          if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
          const b = await readJsonBody(req).catch(() => ({}));
          const tc = String(b.cluster || "local").slice(0, 128), tns = String(b.namespace || ""), tname = String(b.name || "");
          if (!/^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/.test(tns) || !/^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/.test(tname)) return sendJson(res, 400, { error: "Not a valid VM name or namespace" });
          const SN = await import("./utils/servicenow-client.js");
          const corr = `vm-guard:${tc}:${tns}/${tname}`;
          const open = await SN.findOpenIncidentByCorrelation(corr).catch(() => null);
          if (open) return sendJson(res, 200, { number: open.number, existing: true });
          const lines = (Array.isArray(b.findings) ? b.findings : []).slice(0, 15).map((x) => `- ${String(x).slice(0, 200)}`);
          const inc = await SN.createIncident({
            shortDescription: `VM Guard: ${tname} (${tns}, ${tc}) — ${String(b.summary || "needs attention").slice(0, 120)}`,
            description: [`Virtual machine ${tns}/${tname} on cluster ${tc}, reported by VM Guard (TCS Agentic AI).`, "", ...lines, "", b.fix ? `Suggested update: ${String(b.fix).slice(0, 500)}` : "", `Raised by ${actor}.`].filter((x) => x !== null).join("\n"),
            urgency: b.priority === "fix-now" ? "1" : "2", impact: "2", category: "Software",
            correlationId: corr, correlationDisplay: "TCS Agentic AI · VM Guard", cmdbCi: tname,
          });
          const number = inc?.result?.number || inc?.number || null;
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `ServiceNow ${number || "incident"} raised for VM ${tns}/${tname} on ${tc}`, details: { cluster: tc, namespace: tns, name: tname, number }, username: actor, source: "vm-guard" }).catch(() => {});
          return sendJson(res, 200, { number, existing: false });
        }
        if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "VM Guard actions need the Admin role" });
        if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.3 })) return;
        const body = await readJsonBody(req).catch(() => ({}));
        const ns = String(body.namespace || ""), name = String(body.name || "");
        const audit = (title, details) => logAuditTrailEvent({ type: "action_taken", severity: "info", title, details, username: actor, source: "vm-guard" }).catch(() => {});
        switch (url.pathname) {
          case "/api/vm-guard/baseline": { const out = await VG.approveBaseline(vgCluster, ns, name, actor); audit(`VM ${ns}/${name}: current configuration approved as baseline`, out); return sendJson(res, 200, out); }
          case "/api/vm-guard/snapshot": { const out = await VG.snapshotVm(vgCluster, ns, name, actor); audit(`VM ${ns}/${name}: snapshot ${out.snapshot} requested`, out); return sendJson(res, 200, out); }
          case "/api/vm-guard/scan": { const out = await VG.requestScan(vgCluster, ns, name === "*" ? "*" : name); audit(name === "*" ? "VM Guard: disk scan of every VM requested" : `VM ${ns}/${name}: disk scan requested`, out); return sendJson(res, 200, out); }
          default: return sendJson(res, 404, { error: "Unknown VM Guard action" });
        }
      } catch (e) {
        return sendJson(res, e.status || 500, { error: e.message });
      }
    }

    // User & Access (services/user-access.js). Viewing needs Operator or Admin;
    // requesting needs Operator or Admin; approving needs Admin, and someone
    // other than the requester when sign-in is on.
    if (url.pathname === "/api/user-access" || url.pathname.startsWith("/api/user-access/")) {
      const UA = await import("./services/user-access.js");
      const actor = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      try {
        if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "User & Access needs the Operator or Admin role" });
        const ctx = { authorization: req.headers.authorization || null };
        // What a cluster runs for the hub: read its access, or apply one approved
        // change. Changes need the Admin role, as approving does.
        const lm = url.pathname.match(/^\/api\/user-access\/local\/(read|grant|revoke|kubeadmin|expire|unbind|unbindsubject|disable|enable|setpass|sessions|can-i|who-can)$/);
        if (lm) {
          if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
          if (!["read", "can-i", "who-can"].includes(lm[1]) && !checkPermission(req, "manage")) return sendJson(res, 403, { error: "Changing access needs the Admin role" });
          const body = await readJsonBody(req).catch(() => ({}));
          const result = await UA.localOp(lm[1], body);
          if (!["read", "can-i", "who-can"].includes(lm[1])) logAuditTrailEvent({ type: "action_taken", severity: "info", title: `User & Access (from the hub): ${lm[1]} ${body.user || body.q?.user || ""} — ${String(result?.text ?? result).slice(0, 160)}`, details: { op: lm[1] }, username: actor, source: "user-access" }).catch(() => {});
          return sendJson(res, 200, { result });
        }
        const clusters = [...new Set(String(url.searchParams.get("clusters") || "local").split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z0-9._:-]{1,128}$/.test(s)))].slice(0, 50);
        // Entitlement report for auditors.
        if (req.method === "GET" && url.pathname === "/api/user-access/report.csv") {
          const sum = await UA.summary(clusters.length ? clusters : ["local"], ctx);
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: "User & Access: entitlement report exported", details: { clusters }, username: actor, source: "user-access" }).catch(() => {});
          res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="entitlements-${new Date().toISOString().slice(0, 10)}.csv"` });
          return res.end(UA.entitlementCsv(sum));
        }
        const rv = url.pathname.match(/^\/api\/user-access\/reviews(?:\/(AR-\d{3,})(?:\/(decide|close))?)?$/);
        if (rv) {
          if (req.method === "GET" && rv[1] && !rv[2]) return sendJson(res, 200, await UA.getReview(rv[1]));
          if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
          const body = await readJsonBody(req).catch(() => ({}));
          if (!rv[1]) {
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Starting an access review needs the Admin role" });
            const sum = await UA.summary(clusters.length ? clusters : ["local"], ctx);
            return sendJson(res, 200, await UA.createReview(body, sum, actor));
          }
          if (rv[2] === "decide") return sendJson(res, 200, await UA.decideReview(rv[1], body.decisions, actor));
          if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Closing an access review needs the Admin role" });
          return sendJson(res, 200, await UA.closeReview(rv[1], { removeUnreviewed: !!body.removeUnreviewed }, actor));
        }
        // Access insights: suggestions, risk, alerts, guardrails, evidence.
        if (url.pathname === "/api/user-access/insights" || url.pathname.startsWith("/api/user-access/insights/")) {
          const AI = await import("./services/access-insights.js");
          if (req.method === "GET" && url.pathname === "/api/user-access/insights") {
            const sum = await UA.summary(clusters.length ? clusters : ["local"], ctx);
            return sendJson(res, 200, { ...(await AI.insights(sum, { refresh: url.searchParams.get("refresh") === "true" })), you: { name: actor, canApprove: checkPermission(req, "manage") } });
          }
          if (req.method === "GET" && url.pathname === "/api/user-access/insights/evidence.txt") {
            const sum = await UA.summary(clusters.length ? clusters : ["local"], ctx);
            const out = await AI.insights(sum);
            const pol = await AI.policies();
            logAuditTrailEvent({ type: "action_taken", severity: "info", title: "Access governance evidence exported", details: { clusters }, username: actor, source: "user-access" }).catch(() => {});
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="access-evidence-${new Date().toISOString().slice(0, 10)}.txt"` });
            return res.end(AI.evidenceText(out, { policies: pol, policyStats: AI.policyStats(sum.requests || []), actor, dismissed: await AI.dismissedList() }));
          }
          if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
          if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.3 })) return;
          const body = await readJsonBody(req).catch(() => ({}));
          if (url.pathname === "/api/user-access/insights/raise") {
            // One suggestion → its request(s), approved like any other.
            const sgg = AI.lastSuggestion(String(body.id || ""));
            if (!sgg) return sendJson(res, 404, { error: "That suggestion has changed; refresh and try again" });
            const made = [];
            for (const r of sgg.requests) {
              try { made.push(await UA.createRequest(r, actor)); } catch (e) { made.push({ error: e.message }); }
            }
            return sendJson(res, 200, { created: made });
          }
          if (url.pathname === "/api/user-access/insights/dismiss") return sendJson(res, 200, await AI.dismiss(String(body.id || "").slice(0, 40), body.reason, actor, body.title));
          if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "This needs the Admin role" });
          if (url.pathname === "/api/user-access/insights/policy") return sendJson(res, 200, await AI.setPolicy(String(body.id || ""), !!body.enabled, actor));
          if (url.pathname === "/api/user-access/insights/alert") {
            const a = AI.lastAlert(String(body.id || ""));
            if (!a) return sendJson(res, 404, { error: "That alert has changed; refresh and try again" });
            const action = String(body.action || "");
            if (!a.actions.includes(action) && !["confirmed", "notme", "closed"].includes(action)) return sendJson(res, 400, { error: "Not an action for this alert" });
            if (action === "end-sessions") {
              const n = await UA.endSessions(a.cluster, a.user, ctx, actor);
              await AI.setAlertState(a.id, "ticket", actor, { sessionsEnded: n });
              return sendJson(res, 200, { text: `${n} session${n === 1 ? "" : "s"} of ${a.user} ended on ${a.cluster}` });
            }
            if (action === "remove-kubeadmin") return sendJson(res, 200, { request: await UA.createRequest({ kind: "remove-kubeadmin", clusters: [a.cluster], reason: `Security alert: ${a.title}` }, actor) });
            if (action === "disable") return sendJson(res, 200, { request: await UA.createRequest({ kind: "disable", user: a.user, clusters: [a.cluster], reason: `Security alert: ${a.title}` }, actor) });
            if (action === "ask") {
              import("./services/notifications.js").then((NT) => NT.notify({ type: "access_alert", severity: "warning", title: `Was this you, ${a.user}? ${a.title}`, message: `${a.text} ${a.facts.join("; ")}. ${a.user}: answer in Automation Hub → User & Access → Access insights.` })).catch(() => {});
              return sendJson(res, 200, await AI.setAlertState(a.id, "asked", actor));
            }
            if (action === "incident") {
              const SN = await import("./utils/servicenow-client.js");
              const inc = await SN.createIncident({ shortDescription: `Access alert: ${a.title}`.slice(0, 160), description: `${a.text}\n${a.facts.map((f) => `- ${f}`).join("\n")}\nCluster: ${a.cluster}. User: ${a.user}. Raised by ${actor} from TCS Agentic AI (User & Access).`, urgency: a.level === "crit" ? "1" : "2", impact: "2", category: "security" });
              const number = inc?.result?.number || inc?.number || null;
              await AI.setAlertState(a.id, "ticket", actor, { ticket: number });
              return sendJson(res, 200, { number });
            }
            if (action === "notme") {
              await AI.setAlertState(a.id, "notme", actor);
              const q = a.user === "kube:admin" ? await UA.createRequest({ kind: "remove-kubeadmin", clusters: [a.cluster], reason: `Not recognised: ${a.title}` }, actor) : await UA.createRequest({ kind: "disable", user: a.user, clusters: [a.cluster], reason: `Not recognised: ${a.title}` }, actor);
              return sendJson(res, 200, { request: q });
            }
            return sendJson(res, 200, await AI.setAlertState(a.id, action, actor));
          }
          return sendJson(res, 404, { error: "Unknown insights action" });
        }
        if (req.method === "POST" && url.pathname === "/api/user-access/who-can") {
          const body = await readJsonBody(req).catch(() => ({}));
          const c = String(body.cluster || "local");
          if (!/^[A-Za-z0-9._:-]{1,128}$/.test(c) || !/^[a-z*]{1,20}$/.test(String(body.verb || "")) || !/^[a-z0-9.*-]{1,63}$/.test(String(body.resource || "")) || (body.namespace && !UA.validName(body.namespace))) return sendJson(res, 400, { error: "Give a verb, a resource and optionally a namespace" });
          return sendJson(res, 200, await UA.runOn(c, "who-can", { verb: body.verb, resource: body.resource, namespace: body.namespace || null, group: String(body.group || "") }, ctx));
        }
        if (req.method === "POST" && ["/api/user-access/baseline", "/api/user-access/rotation", "/api/user-access/can-i"].includes(url.pathname)) {
          const body = await readJsonBody(req).catch(() => ({}));
          if (url.pathname === "/api/user-access/can-i") {
            const c = String(body.cluster || "local");
            if (!/^[A-Za-z0-9._:-]{1,128}$/.test(c) || !UA.validUser(body.user) || !/^[a-z*]{1,20}$/.test(String(body.verb || "")) || !/^[a-z0-9.*-]{1,63}$/.test(String(body.resource || "")) || (body.namespace && !UA.validName(body.namespace))) return sendJson(res, 400, { error: "Give a user, a verb, a resource and optionally a namespace" });
            return sendJson(res, 200, await UA.runOn(c, "can-i", { user: body.user, verb: body.verb, resource: body.resource, namespace: body.namespace || null, group: String(body.group || "") }, ctx));
          }
          if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "This needs the Admin role" });
          if (url.pathname === "/api/user-access/baseline") return sendJson(res, 200, await UA.acceptBaseline(Array.isArray(body.keys) ? body.keys : [], actor));
          return sendJson(res, 200, { rotation: await UA.setRotation(body.user, body.everyDays || null, actor) });
        }
        if (req.method === "GET" && url.pathname === "/api/user-access") {
          const out = await UA.summary(clusters.length ? clusters : ["local"], ctx);
          const AIs = await import("./services/access-insights.js");
          return sendJson(res, 200, { ...out, you: { name: actor, canApprove: checkPermission(req, "manage"), selfApprove: getAuthMode() === "none" || (String(process.env.USER_ACCESS_ALLOW_SELF_APPROVE).toLowerCase() === "true" && !(await AIs.selfApprovalBlocked())) } });
        }
        const m = url.pathname.match(/^\/api\/user-access\/requests(?:\/(UA-\d{4,})\/(approve|reject|ticket|manifest|override|replace|ref))?$/);
        if (!m) return sendJson(res, 404, { error: "Unknown User & Access action" });
        if (req.method === "GET" && m[2] === "manifest") {
          const q = await UA.getRequest(m[1]);
          if (q.kind !== "grant") return sendJson(res, 400, { error: "Only access grants have manifests" });
          res.writeHead(200, { "Content-Type": "text/yaml; charset=utf-8", "Content-Disposition": `attachment; filename="${q.id}.yaml"` });
          return res.end(UA.grantManifests({ ...q, delivery: q.delivery === "direct" ? "gitops" : q.delivery }));
        }
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.3 })) return;
        const body = await readJsonBody(req).catch(() => ({}));
        if (!m[1]) return sendJson(res, 200, await UA.createRequest(body, actor));
        if (m[2] === "ticket") {
          const q = await UA.getRequest(m[1]);
          if (q.ticket) return sendJson(res, 200, { number: q.ticket, existing: true });
          const SN = await import("./utils/servicenow-client.js");
          const cr = await SN.createChangeRequest({
            shortDescription: `Access request ${q.id}: ${q.title}`.slice(0, 160),
            description: [`${q.title}.`, `Clusters: ${q.clusters.join(", ")}.`, q.reason ? `Reason: ${q.reason}` : "", `Requested by ${q.requestedBy} in TCS Agentic AI (User & Access).`].filter(Boolean).join("\n"),
            risk: q.role === "cluster-admin" || q.kind === "remove-kubeadmin" ? "high" : "low", category: "Software",
            justification: q.reason || "Access change requested through User & Access.",
            implementationPlan: "Applied by TCS Agentic AI after approval in User & Access; results recorded per cluster.",
            backoutPlan: q.kind === "grant" ? "Remove the person from the platform-managed group on each cluster (User & Access: Remove everywhere)." : "Re-grant access through User & Access.",
          });
          const number = cr?.result?.number || cr?.number || null;
          if (number) await UA.setTicket(q.id, number, cr?.result?.sys_id || cr?.sys_id || null);
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `ServiceNow ${number || "change"} raised for access request ${q.id}`, details: { id: q.id, number }, username: actor, source: "user-access" }).catch(() => {});
          return sendJson(res, 200, { number });
        }
        if (m[2] === "ref") return sendJson(res, 200, await UA.setChangeRef(m[1], String(body.ref || "").trim().toUpperCase(), actor));
        if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Approving access changes needs the Admin role" });
        if (m[2] === "reject") return sendJson(res, 200, await UA.rejectRequest(m[1], actor, body.note));
        if (m[2] === "override") return sendJson(res, 200, await UA.overrideRequest(m[1], actor, body.reason));
        if (m[2] === "replace") return sendJson(res, 200, await UA.replaceRequest(m[1], Number(body.index) || 0, actor));
        // Self-approval: allowed without sign-in, or when configured, unless the guardrail forbids it.
        const AIp = await import("./services/access-insights.js");
        const allowSelf = getAuthMode() === "none" || (String(process.env.USER_ACCESS_ALLOW_SELF_APPROVE).toLowerCase() === "true" && !(await AIp.selfApprovalBlocked()));
        return sendJson(res, 200, await UA.approveRequest(m[1], actor, { allowSelf, ctx }));
      } catch (e) {
        return sendJson(res, e.status || 500, { error: e.message });
      }
    }

    // AI answer accuracy on this cluster (agent): start a run, read its progress.
    if (url.pathname === "/api/ai-eval/run" || url.pathname.startsWith("/api/ai-eval/run/")) {
      const isAdmin = checkPermission(req, "manage") || req.user?.method === "token" || getAuthMode() === "none";
      if (!isAdmin) return sendJson(res, 403, { error: "Admins only" });
      try {
        if (req.method === "POST" && url.pathname === "/api/ai-eval/run") {
          const b = await readJsonBody(req).catch(() => ({}));
          return sendJson(res, 200, { id: aiEvalStart({ custom: Array.isArray(b.custom) ? b.custom : [] }) });
        }
        if (req.method === "GET") return sendJson(res, 200, aiEvalStatus(url.pathname.split("/").pop()));
        return sendJson(res, 405, { error: "Method not allowed" });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }

    // AI answer accuracy (hub): history, run now, review 👎 answers.
    if (url.pathname === "/api/ai-quality" || url.pathname.startsWith("/api/ai-quality/")) {
      const Q = await import("./services/ai-quality.js");
      const isAdmin = checkPermission(req, "manage") || getAuthMode() === "none";
      try {
        if (req.method === "GET" && url.pathname === "/api/ai-quality") {
          const qc = requestedCluster(url);
          const runs = (await Q.runs()).filter((r) => sameCluster(r.cluster, qc));
          const latest = {};
          for (const r of runs) if (!latest[r.cluster]) latest[r.cluster] = r;
          const fb = (await Q.feedback()).filter((f) => !f.cluster || sameCluster(f.cluster, qc));
          const { deepTier } = await import("./services/llm.js");
          const deep = deepTier();
          return sendJson(res, 200, {
            latest: Object.values(latest),
            trend: runs.slice(0, 60).map((r) => ({ cluster: r.cluster, at: r.at, accuracy: r.summary?.accuracy, madeUp: r.summary?.madeUpReachingUsers })).reverse(),
            feedback: { new: fb.filter((f) => f.status === "new").length, accepted: fb.filter((f) => f.status === "accepted").length, items: fb.filter((f) => f.status !== "dismissed").slice(0, 50) },
            running: !!_quality.running, progress: Object.fromEntries(Object.entries(_quality.progress).filter(([c]) => sameCluster(c, qc))), lastAt: _quality.lastAt || null,
            settings: { nightly: String(process.env.AI_QUALITY_NIGHTLY || "on").toLowerCase() !== "off", hour: Number(process.env.AI_QUALITY_HOUR ?? 1), deepModel: deep ? (deep.azureDeployment || deep.model || deep.provider) : null, grounding: (await import("./services/answer-grounding.js")).groundingMode(), maxQuestions: Number(process.env.AI_QUALITY_MAX_QUESTIONS) || 150 },
            you: { isAdmin },
          });
        }
        if (!isAdmin) return sendJson(res, 403, { error: "Admins only" });
        if (req.method === "POST" && url.pathname === "/api/ai-quality/run") {
          if (enforceRateLimit(req, res, { burst: 2, refillPerSec: 0.01 })) return;
          qualityFleetRun({ by: req.user?.name || "admin", only: requestedCluster(url) }).catch(() => {});
          return sendJson(res, 202, { started: true });
        }
        const fm = url.pathname.match(/^\/api\/ai-quality\/feedback\/([a-z0-9-]{3,40})$/);
        if (req.method === "POST" && fm) {
          const b = await readJsonBody(req).catch(() => ({}));
          return sendJson(res, 200, await Q.reviewFeedback(fm[1], { action: b.action, expect: b.expect, by: req.user?.name || "admin" }));
        }
        return sendJson(res, 404, { error: "Unknown AI quality action" });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    }

    // Fleet knowledge graph: one cluster's graph, answered by that cluster's agent.
    if (url.pathname === "/api/graph" || url.pathname.startsWith("/api/graph/")) {
      const KG = await import("./services/knowledge-graph/index.js");
      const kgCluster = MCP_MODE === "spoke" ? "local" : (url.searchParams.get("cluster") || "local");
      const q = (k, max = 253) => (url.searchParams.get(k) || "").slice(0, max) || null;
      const isAdmin = checkPermission(req, "manage") || req.user?.method === "token" || getAuthMode() === "none";
      try {
        if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed" });
        if (!KG.enabled()) return sendJson(res, 200, { enabled: false });
        const fresh = url.searchParams.get("refresh") === "true";
        if (url.pathname === "/api/graph") return sendJson(res, 200, { enabled: true, ...KG.summary(await KG.clusterGraph(kgCluster, { fresh })) });
        if (url.pathname === "/api/graph/export") {
          if (!isAdmin) return sendJson(res, 403, { error: "Admins only" });
          return sendJson(res, 200, (await KG.clusterGraph(kgCluster, { fresh })).toJSON());
        }
        // Who holds what is an administrator's question.
        if (["/api/graph/access", "/api/graph/who-can", "/api/graph/hidden-admins"].includes(url.pathname) && !isAdmin) return sendJson(res, 403, { error: "Access paths are shown to admins" });
        if (url.pathname === "/api/graph/access") return sendJson(res, 200, await KG.ask(kgCluster, "access", { user: q("user"), verb: q("verb", 64) || "*", resource: q("resource", 64) || "*", namespace: q("namespace"), fresh }));
        if (url.pathname === "/api/graph/who-can") return sendJson(res, 200, await KG.ask(kgCluster, "who-can", { verb: q("verb", 64) || "get", resource: q("resource", 64) || "secrets", namespace: q("namespace"), fresh }));
        if (url.pathname === "/api/graph/hidden-admins") return sendJson(res, 200, await KG.ask(kgCluster, "hidden-admins", { fresh }));
        if (url.pathname === "/api/graph/blast") return sendJson(res, 200, await KG.ask(kgCluster, "blast", { node: q("node"), includeSystem: url.searchParams.get("system") === "true", fresh }));
        if (url.pathname === "/api/graph/depends") return sendJson(res, 200, await KG.ask(kgCluster, "depends", { ns: q("ns"), name: q("name"), fresh }));
        if (url.pathname === "/api/graph/image-usage") return sendJson(res, 200, await KG.ask(kgCluster, "image-usage", { repo: q("repo", 512), fresh }));
        if (url.pathname === "/api/graph/image-inside") return sendJson(res, 200, await (await import("./services/image-sbom.js")).imageInside(q("image", 512), { ns: q("ns"), workload: q("workload") }));
        if (url.pathname === "/api/graph/packages") return sendJson(res, 200, await (await import("./services/image-sbom.js")).packageUsage(String(url.searchParams.get("names") || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 20)));
        if (url.pathname === "/api/graph/attack-paths") return sendJson(res, 200, await KG.ask(kgCluster, "attack-paths", { includeSystem: url.searchParams.get("system") === "true", fresh }));
        if (url.pathname === "/api/graph/ai-bom") return sendJson(res, 200, await KG.ask(kgCluster, "ai-bom", { model: q("model"), fresh }));
        return sendJson(res, 404, { error: "Unknown graph question" });
      } catch (e) {
        if (!e.status) console.error("[knowledge-graph]", url.pathname, e.stack || e.message);
        return sendJson(res, e.status || 500, { error: e.message });
      }
    }

    // Fleet knowledge graph on the hub: status, sync, access across clusters,
    // VM move groups, history and (Neo4j) read-only queries.
    if (url.pathname === "/api/graph-fleet" || url.pathname.startsWith("/api/graph-fleet/")) {
      const KG = await import("./services/knowledge-graph/index.js");
      const isAdmin = checkPermission(req, "manage") || getAuthMode() === "none";
      try {
        if (!KG.enabled()) return sendJson(res, 200, { enabled: false });
        if (req.method === "GET" && url.pathname === "/api/graph-fleet") {
          const st = await KG.fleetStatus();
          if (!st.clusters.length && !_graphSync.running) graphFleetSync().catch(() => {});
          return sendJson(res, 200, { ...st, syncing: !!_graphSync.running, lastSync: _graphSync.at, you: { isAdmin } });
        }
        if (req.method === "POST" && url.pathname === "/api/graph-fleet/sync") {
          if (!isAdmin) return sendJson(res, 403, { error: "Admins only" });
          if (enforceRateLimit(req, res, { burst: 2, refillPerSec: 0.02 })) return;
          return sendJson(res, 200, await graphFleetSync());
        }
        if (req.method === "GET" && url.pathname === "/api/graph-fleet/access") {
          if (!isAdmin) return sendJson(res, 403, { error: "Access paths are shown to admins" });
          const user = (url.searchParams.get("user") || "").slice(0, 253);
          if (!user) return sendJson(res, 400, { error: "Say whose access to explain" });
          const qs = new URLSearchParams({ user, verb: url.searchParams.get("verb") || "*", resource: url.searchParams.get("resource") || "*" });
          if (url.searchParams.get("namespace")) qs.set("namespace", url.searchParams.get("namespace"));
          const clusters = graphClusters();
          return sendJson(res, 200, await KG.fleetAccess(clusters, async (c) => graphAsk(c, `/api/graph/access?${qs}`)));
        }
        if (req.method === "GET" && url.pathname === "/api/graph-fleet/changes") {
          const c = (url.searchParams.get("cluster") || "").slice(0, 128), since = url.searchParams.get("since");
          if (!c || !since || Number.isNaN(Date.parse(since))) return sendJson(res, 400, { error: "Give a cluster and a time (since=ISO date)" });
          return sendJson(res, 200, await KG.changesSince(c, new Date(since).toISOString()));
        }
        if (req.method === "POST" && url.pathname === "/api/graph-fleet/move-groups") {
          if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.2 })) return;
          const b = await readJsonBody(req).catch(() => ({}));
          let flows = Array.isArray(b.flows) ? b.flows : [];
          if (!flows.length && typeof b.csv === "string") flows = parseFlowCsv(b.csv);
          if (!flows.length) return sendJson(res, 400, { error: "Give traffic between VMs: CSV with source, destination and bytes per day (from NSX, Aria Operations for Networks or firewall logs)" });
          if (flows.length > 200_000) return sendJson(res, 400, { error: "Too many rows (over 200,000)" });
          const vms = Array.isArray(b.vms) ? b.vms.slice(0, 20_000).map((v) => ({ name: String(v.name || ""), diskGB: Number(v.diskGB) || 0, app: v.app ? String(v.app) : null })) : [];
          return sendJson(res, 200, KG.A.moveGroups({ flows, vms, minBytes: Number(b.minBytes) >= 0 ? Number(b.minBytes) : 1_000_000 }));
        }
        // Explore, Insights, saved questions and Ask: the whole fleet, admins only
        // (it shows who holds what everywhere).
        if (["/api/graph-fleet/search", "/api/graph-fleet/neighbours", "/api/graph-fleet/insights", "/api/graph-fleet/saved", "/api/graph-fleet/ask"].some((x) => url.pathname === x || url.pathname.startsWith(x + "/")) && !isAdmin) {
          return sendJson(res, 403, { error: "The fleet graph is shown to admins" });
        }
        if (req.method === "GET" && url.pathname === "/api/graph-fleet/search") {
          const fv = await KG.fleetView();
          const kinds = url.searchParams.get("kinds") ? url.searchParams.get("kinds").split(",").slice(0, 20) : null;
          return sendJson(res, 200, { results: KG.F.search(fv.g, (url.searchParams.get("q") || "").slice(0, 120), { kinds }) });
        }
        if (req.method === "GET" && url.pathname === "/api/graph-fleet/neighbours") {
          const fv = await KG.fleetView();
          const depth = Math.min(3, Math.max(1, Number(url.searchParams.get("depth")) || 1));
          const kinds = url.searchParams.get("kinds") ? url.searchParams.get("kinds").split(",").slice(0, 20) : null;
          return sendJson(res, 200, KG.F.neighbours(fv.g, (url.searchParams.get("id") || "").slice(0, 600), { depth, kinds }));
        }
        if (req.method === "GET" && url.pathname === "/api/graph-fleet/insights") {
          return sendJson(res, 200, await KG.fleetInsights({ fresh: url.searchParams.get("refresh") === "true" }));
        }
        if (req.method === "GET" && url.pathname === "/api/graph-fleet/saved") {
          return sendJson(res, 200, { neo4j: !!KG.storeOf("neo4j"), questions: KG.F.SAVED.map(({ id, label }) => ({ id, label })) });
        }
        const _sv = url.pathname.match(/^\/api\/graph-fleet\/saved\/([a-z0-9-]{1,40})$/);
        if (req.method === "POST" && _sv) {
          if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.5 })) return;
          return sendJson(res, 200, await KG.runSaved(_sv[1]));
        }
        if (req.method === "POST" && url.pathname === "/api/graph-fleet/ask") {
          if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
          const b = await readJsonBody(req).catch(() => ({}));
          const provider = process.env.KG_ASK_PROVIDER || null; // "private" keeps questions on the on-prem models
          const out = await KG.F.ask(String(b.question || "").slice(0, 500), { llm: (o) => callLLM(o), neo: KG.storeOf("neo4j"), provider });
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Knowledge graph question: ${out.question.slice(0, 120)}`, details: { cypher: out.cypher, rows: out.rows.length }, username: req.user?.name || "admin", source: "knowledge-graph" }).catch(() => {});
          return sendJson(res, 200, out);
        }
        if (req.method === "POST" && url.pathname === "/api/graph-fleet/query") {
          if (!isAdmin) return sendJson(res, 403, { error: "Admins only" });
          const neo = KG.storeOf("neo4j");
          if (!neo) return sendJson(res, 501, { error: "Graph queries need Neo4j (set NEO4J_URL on the hub)" });
          if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.2 })) return;
          const b = await readJsonBody(req).catch(() => ({}));
          return sendJson(res, 200, { rows: await neo.query(String(b.cypher || "").slice(0, 4000), b.params && typeof b.params === "object" ? b.params : {}) });
        }
        return sendJson(res, 404, { error: "Unknown fleet graph action" });
      } catch (e) {
        if (!e.status) console.error("[knowledge-graph] fleet", url.pathname, e.stack || e.message);
        return sendJson(res, e.status || 500, { error: e.message, ...(e.cypher ? { cypher: e.cypher } : {}) });
      }
    }

    // Ops Twin (services/ops-twin.js): what-if simulations on a live copy of a
    // cluster. Read-only. A spoke cluster's request is answered by its own agent.
    if (url.pathname === "/api/ops-twin" || url.pathname.startsWith("/api/ops-twin/")) {
      const OT = await import("./services/ops-twin.js");
      const otCluster = MCP_MODE === "spoke" ? "local" : (url.searchParams.get("cluster") || "local");
      const actor = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
      try {
        if (req.method === "GET" && url.pathname === "/api/ops-twin") {
          const twin = await OT.snapshot(otCluster, { fresh: url.searchParams.get("refresh") === "true" });
          const accuracy = await OT.verifyPredictions("local", twin).catch(() => null);
          const trend = await OT.resilienceTrend("local").catch(() => []);
          return sendJson(res, 200, { ...OT.overview(twin), scenarios: OT.SCENARIOS, history: OT.history(otCluster), accuracy, resilience: { trend }, sites: Object.keys(twin.sites || {}), namespaces: [...new Set(twin.pods.map((p) => p.ns))].sort(), usageKnown: twin.usageKnown, guardrail: String(process.env.OPS_TWIN_GUARDRAIL || "true").toLowerCase() !== "false", you: { canRaise: checkPermission(req, "write"), isAdmin: checkPermission(req, "manage") } });
        }
        if (req.method === "GET" && url.pathname === "/api/ops-twin/export") {
          // The compact twin a hub uses for a DR check. No secrets, no bindings.
          if (!checkPermission(req, "read")) return sendJson(res, 403, { error: "Forbidden" });
          return sendJson(res, 200, OT.exportTwin(await OT.snapshot(otCluster)));
        }
        if (req.method === "GET" && url.pathname === "/api/ops-twin/accuracy") {
          return sendJson(res, 200, await OT.verifyPredictions("local", await OT.snapshot(otCluster, { fresh: true })));
        }
        if (req.method === "POST" && url.pathname === "/api/ops-twin/resilience") {
          if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.05 })) return;
          const b = await readJsonBody(req).catch(() => ({}));
          return sendJson(res, 200, await OT.resilienceCheck("local", { critical: b.critical || process.env.OPS_TWIN_CRITICAL_NAMESPACES || null }));
        }
        if (req.method === "POST" && url.pathname === "/api/ops-twin/evidence") {
          const b = await readJsonBody(req).catch(() => ({}));
          const out = await OT.run(otCluster, b.scenario, { actor });
          res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="ops-twin-evidence-${otCluster}-${new Date().toISOString().slice(0, 10)}.txt"` });
          return res.end(OT.evidence(out, { actor, ticket: String(b.ticket || "").slice(0, 40) || null }));
        }
        if (req.method === "POST" && url.pathname === "/api/ops-twin/failover") {
          // Can cluster B take cluster A's workloads? Both twins are read, then compared here.
          if (enforceRateLimit(req, res, { burst: 3, refillPerSec: 0.05 })) return;
          const b = await readJsonBody(req).catch(() => ({}));
          const from = String(b.from || "").slice(0, 128), to = String(b.to || "").slice(0, 128);
          if (!from || !to || from === to) return sendJson(res, 400, { error: "Pick two different clusters" });
          const SP = await import("./services/spoke-proxy.js");
          const twinOf = async (c) => {
            if (c === "local" || !SP.hasSpoke(c)) {
              if (c !== "local") throw Object.assign(new Error(`${c} has no spoke agent: DR checks need the agent on both clusters`), { status: 400 });
              return OT.snapshot("local");
            }
            const headers = { Accept: "application/json" };
            if (req.headers.authorization) headers.Authorization = req.headers.authorization;
            const r = await SP.fedFetch(new URL("/api/ops-twin/export", SP.getSpokeUrl(c)).toString(), { headers, signal: AbortSignal.timeout(60_000) }).catch((e) => { throw Object.assign(new Error(`${c} did not answer (${e.message})`), { status: 502 }); });
            if (r.status === 404) throw Object.assign(new Error(`The agent on ${c} is an older version: redeploy it for DR checks`), { status: 502 });
            if (!r.ok) throw Object.assign(new Error(`${c} answered ${r.status}`), { status: 502 });
            return r.json();
          };
          const [src, dst] = await Promise.all([twinOf(from), twinOf(to)]);
          src.cluster = from; dst.cluster = to;
          const out = OT.failover(src, dst, { namespaces: b.namespaces || null, critical: b.critical || null });
          out.risk = OT.computeRisk(out, { cluster: to, critical: b.critical });
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Ops Twin DR check: ${from} → ${to}: ${out.verdict.title}`, details: { from, to, verdict: out.verdict.level }, username: actor, source: "ops-twin" }).catch(() => {});
          return sendJson(res, 200, { ...out, report: OT.report(out) });
        }
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        if (url.pathname === "/api/ops-twin/change") {
          // A ServiceNow change request carrying the simulation, raised from the hub.
          if (!checkPermission(req, "write")) return sendJson(res, 403, { error: "Raising change requests needs the Operator or Admin role" });
          if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
          const b = await readJsonBody(req).catch(() => ({}));
          const tc = String(b.cluster || "local").slice(0, 128);
          const reportText = String(b.report || "").slice(0, 20000);
          const subject = String(b.subject || "").slice(0, 160), title = String(b.verdict || "").slice(0, 80);
          if (!reportText || !subject) return sendJson(res, 400, { error: "Run a simulation first" });
          const level = String(b.level || "warn");
          const risk = b.risk && Number.isFinite(Number(b.risk.score)) ? { score: Math.max(0, Math.min(100, Math.round(Number(b.risk.score)))), level: String(b.risk.level || "").slice(0, 10) } : null;
          // Guardrail: a change the twin says would stop something, or scores
          // High, is not raised unless an Admin overrides it with a reason.
          const blocked = level === "crit" || (risk && risk.score >= 67);
          const override = String(b.override || "").trim().slice(0, 300);
          if (blocked && String(process.env.OPS_TWIN_GUARDRAIL || "true").toLowerCase() !== "false") {
            if (!override) return sendJson(res, 409, { error: "Guardrail: the twin predicts this change stops something or is high risk. Fix the findings first, or an Admin can override with a reason.", guardrail: true });
            if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Only an Admin can override the guardrail" });
            logAuditTrailEvent({ type: "action_taken", severity: "warning", title: `Ops Twin guardrail overridden by ${actor}: ${subject} on ${tc}`, details: { cluster: tc, subject, verdict: title, risk, reason: override }, username: actor, source: "ops-twin" }).catch(() => {});
          }
          const SN = await import("./utils/servicenow-client.js");
          const cr = await SN.createChangeRequest({
            shortDescription: `${String(b.label || "Change").slice(0, 40)}: ${subject} (${tc}) — Ops Twin: ${title}`,
            description: `${reportText}\n\nSimulated by Ops Twin (TCS Agentic AI) on a live copy of cluster ${tc}. Raised by ${actor}.${risk ? `\nRisk score: ${risk.score}/100 (${risk.level}).` : ""}${blocked && override ? `\nGuardrail overridden by ${actor}: ${override}` : ""}`,
            risk: risk ? (risk.score >= 67 ? "high" : risk.score >= 34 ? "moderate" : "low") : level === "crit" ? "high" : level === "warn" ? "moderate" : "low",
            impact: level === "crit" ? "2" : "3",
            justification: "Impact rehearsed on the Ops Twin before the change.",
            implementationPlan: (Array.isArray(b.plan) ? b.plan : []).slice(0, 20).map((s, i) => `${i + 1}. ${String(s).slice(0, 200)}`).join("\n"),
            testPlan: "Re-run the same Ops Twin scenario just before the window; the verdict must be unchanged.",
          });
          const number = cr?.result?.number || cr?.number || null;
          logAuditTrailEvent({ type: "action_taken", severity: "info", title: `ServiceNow ${number || "change"} raised from Ops Twin: ${subject} on ${tc}`, details: { cluster: tc, subject, verdict: title, number }, username: actor, source: "ops-twin" }).catch(() => {});
          return sendJson(res, 200, { number });
        }
        if (enforceRateLimit(req, res, { burst: 10, refillPerSec: 0.5 })) return;
        const body = await readJsonBody(req).catch(() => ({}));
        let sc = body.scenario;
        if (url.pathname === "/api/ops-twin/ask") {
          const twin = await OT.snapshot(otCluster);
          sc = OT.parseQuestion(twin, String(body.question || "").slice(0, 500));
          if (!sc) return sendJson(res, 400, { error: "Ask about a node, a rack or a GPU by name — for example “what if tcsaiinode1 goes down?”, “drain worker-03”, “add a model of 40 GiB”, “is the upgrade safe?” or “migrate 30 VMs of 4 cores and 16 GiB”." });
        } else if (url.pathname !== "/api/ops-twin/simulate") return sendJson(res, 404, { error: "Unknown Ops Twin action" });
        const out = await OT.run(otCluster, sc, { actor, fresh: !!body.fresh });
        logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Ops Twin what-if: ${OT.SCENARIOS.find((s) => s.id === out.scenario.kind)?.label} — ${out.scenario.subject}: ${out.verdict.title}`, details: { cluster: otCluster, scenario: sc, verdict: out.verdict.level }, username: actor, source: "ops-twin" }).catch(() => {});
        return sendJson(res, 200, { ...out, report: OT.report(out), parsed: url.pathname === "/api/ops-twin/ask" ? sc : undefined });
      } catch (e) {
        return sendJson(res, e.status || 500, { error: e.message });
      }
    }

    if (req.method === "GET" && url.pathname === "/api/dashboard/image-vulns") {
      const _ivHandler = async () => {
        const ns = url.searchParams.get("namespace") || undefined;
        const scan = await runImageScan(ns);
        // Integration status of every scanner engine (for the Scan Sources panel)
        let sources = [];
        try {
          sources = await detectScanSources();
          for (const s of sources) s.active = (s.id === scan.scannerType);
        } catch { sources = []; }
        const riskScore = Math.max(0, 100 - scan.critical * 15 - scan.high * 8 - scan.medium * 3 - scan.low * 1);
        const grade = riskScore >= 90 ? "A" : riskScore >= 80 ? "B" : riskScore >= 70 ? "C" : riskScore >= 60 ? "D" : "F";

        // "Actively exploited" = listed in CISA's KEV catalog, loaded from
        // CISA's feed (services/kev-feed.js). Nothing else sets it — a high
        // CVSS is severe, not exploited. If the catalog cannot be loaded no
        // finding is flagged, and `kev.status` says so.
        const KEV_SET = await getKevSet();
        const isExploitable = (v) => KEV_SET.has((v.id || "").toUpperCase());

        // Risk-based prioritisation (services/vuln-priority.js): KEV + EPSS +
        // fix availability + where the image runs. Deterministic — no AI.
        // EPSS is fetched in bounded batches; ask for Critical/High first so a
        // very large cluster fills the important scores on the first scan.
        const _sevR = { critical: 0, high: 1, medium: 2, low: 3 };
        const liveVulns = [];
        for (const r of scan.results) if (r.source !== "static") for (const v of (r.vulnerabilities || [])) liveVulns.push(v);
        liveVulns.sort((a, b) => (_sevR[a.severity] ?? 4) - (_sevR[b.severity] ?? 4));
        const EPSS = await getEpssScores(liveVulns.map(v => v.id)).catch(() => new Map());
        let runtimeCtx = { available: false, lookup: () => null };
        try { runtimeCtx = await collectRuntimeContext(); } catch { /* no pod access */ }
        for (const r of scan.results) {
          r.vulnerabilities = (r.vulnerabilities || []).map(v => enrichVuln(v, { kev: KEV_SET, epss: EPSS })).sort(compareVulns);
          r.runtime = runtimeCtx.available ? runtimeCtx.lookup(r.image) : null;
          r.priority = prioritizeImage(r, r.runtime);
        }
        const prioritized = scan.results.slice().sort((a, b) => tierRank(a.priority.tier) - tierRank(b.priority.tier) || b.priority.score - a.priority.score);
        const cveAgg = aggregateCves(prioritized);
        const tierCounts = Object.fromEntries(TIERS.map(t => [t, prioritized.filter(r => r.priority.tier === t).length]));
        const nsCoverage = {};
        for (const r of prioritized) {
          const ns = r.namespace || "—";
          nsCoverage[ns] = nsCoverage[ns] || { namespace: ns, images: 0, live: 0, fixNow: 0, critical: 0, high: 0 };
          const n = nsCoverage[ns];
          n.images++; if (r.source !== "static") n.live++;
          if (r.priority.tier === "fix-now") n.fixNow++;
          n.critical += r.critical || 0; n.high += r.high || 0;
        }
        const prioritization = {
          tiers: tierCounts,
          funnel: buildFunnel(cveAgg.rows, { runtimeKnown: runtimeCtx.available }),
          runtimeKnown: runtimeCtx.available,
          runningImages: prioritized.filter(r => r.priority.running).length,
          exposedImages: prioritized.filter(r => r.priority.exposed).length,
          privilegedImages: prioritized.filter(r => r.priority.privileged).length,
          uniqueCves: cveAgg.total,
          kevCves: cveAgg.rows.filter(c => c.kev).length,
          epss: epssStatus(),
          namespaces: Object.values(nsCoverage).sort((a, b) => b.fixNow - a.fixNow || b.critical - a.critical).slice(0, 50),
        };

        // Count actively-exploitable findings across all scanned images
        let exploitableCount = 0;
        for (const r of scan.results) {
          for (const v of (r.vulnerabilities || [])) if (isExploitable(v)) exploitableCount++;
        }

        // One-line, human-readable reason behind the grade — the "why"
        const comp = scan.compliance || {};
        const reasonParts = [];
        if (scan.critical > 0) reasonParts.push(`${scan.critical} Critical`);
        if (scan.high > 0) reasonParts.push(`${scan.high} High`);
        if (exploitableCount > 0) reasonParts.push(`${exploitableCount} in CISA KEV`);
        if ((comp.signed || 0) === 0 && (comp.total || 0) > 0) reasonParts.push(`0/${comp.total} signed`);
        if ((scan.maxCVSS || 0) > 0) reasonParts.push(`max CVSS ${(scan.maxCVSS).toFixed(1)}`);
        const scoreReason = reasonParts.length ? reasonParts.join(" · ") : "No significant findings";

        // Recommended remediation per image — the dominant fix action
        const recommendFix = (r) => {
          const fixables = (r.vulnerabilities || []).filter(v => v.fixedBy);
          if (fixables.length === 0) return null;
          // Prefer a concrete package upgrade if present
          const pkgFix = fixables.find(v => v.package && /^\d|\bv?\d+\./.test(String(v.fixedBy || "")));
          if (pkgFix) return `Upgrade ${pkgFix.package} → ${pkgFix.fixedBy} (fixes ${fixables.length} of ${r.totalVulns})`;
          return `${fixables[0].fixedBy} — resolves ${fixables.length} of ${r.totalVulns} findings`;
        };

        return {
          scannerType: scan.scannerType,
          sources,
          coverage: scan.coverage || null,
          timestamp: scan.timestamp,
          scope: scan.namespace,
          totalImages: scan.totalImages,
          totalVulns: scan.totalVulns,
          critical: scan.critical,
          high: scan.high,
          medium: scan.medium,
          low: scan.low,
          fixable: scan.fixable,
          exploitable: exploitableCount,
          kev: kevStatus(),
          maxCVSS: scan.maxCVSS || 0,
          riskScore, grade, scoreReason,
          compliance: scan.compliance || { avgScore: 0, signed: 0, sbom: 0, pinned: 0, trusted: 0, total: 0 },
          ageSummary: scan.ageSummary || { fresh: 0, aging: 0, stale: 0, current: 0, unknown: 0 },
          prioritization,
          cves: cveAgg.rows,
          topImages: prioritized.slice(0, 100).map(r => ({
            image: r.image.length > 60 ? "..." + r.image.slice(-57) : r.image,
            fullImage: r.image,
            namespace: r.namespace,
            source: r.source || null,
            critical: r.critical, high: r.high, medium: r.medium, low: r.low,
            fixable: r.fixable, total: r.totalVulns,
            maxCVSS: r.maxCVSS || 0,
            exploitable: (r.vulnerabilities || []).filter(isExploitable).length,
            recommendedFix: recommendFix(r),
            age: r.age || null,
            workload: r.workload || null,
            priority: r.priority,
            runtime: r.runtime ? { running: r.runtime.running, podCount: r.runtime.podCount, namespaces: r.runtime.namespaces, exposure: r.runtime.exposure, privileged: r.runtime.privileged, root: r.runtime.root, pods: r.runtime.pods.slice(0, 5) } : null,
            pods: r.pods ? r.pods.slice(0, 5).map(p => ({ pod: p.pod, namespace: p.namespace, container: p.container })) : [],
            complianceBadges: r.compliance?.badges || [],
            complianceScore: r.compliance?.score || 0,
            complianceIssues: r.compliance?.issues || [],
            vulnerabilities: (r.vulnerabilities || []).slice(0, 25).map(v => ({
              id: v.id, severity: v.severity, package: v.package || "", version: v.version || "",
              fix: v.fixedBy, cvss: v.cvss || 0, link: v.link || null,
              exploitable: isExploitable(v), kev: isExploitable(v),
              cvssEstimated: !!v.cvssEstimated,
              epss: v.epss ?? null, epssPercentile: v.epssPercentile ?? null,
              publishedDate: v.publishedDate || null,
              description: (v.description || "").slice(0, 150),
            })),
          })),
          history: getScanHistory().slice(0, 5),
        };
      };
      try {
        const data = await withClusterContext(url, _ivHandler);
        if (data === null) {
          const _ivCluster = url.searchParams.get("cluster");
          const cached = getAgentCachedResponse(_ivCluster, "/api/dashboard/image-vulns", { skipFreshnessCheck: true });
          if (cached) return sendJson(res, 200, cached);
          return sendJson(res, 200, { available: false, source: "agent-cache", message: "Not installed on this cluster" });
        }
        // Fleet mode: only for the aggregate (no specific cluster requested).
        // OFF by default → single-cluster response is byte-identical to today.
        if (FLEET_SCAN_ENABLED && !url.searchParams.get("cluster") && data && data.available !== false) {
          return sendJson(res, 200, buildFleetImageVulns(data));
        }
        sendJson(res, 200, data);
      } catch (err) {
        sendJson(res, 200, { scannerType: "unknown", totalImages: 0, totalVulns: 0, critical: 0, high: 0, medium: 0, low: 0, fixable: 0, maxCVSS: 0, riskScore: 0, grade: "?", topImages: [], history: [], compliance: { avgScore: 0, signed: 0, sbom: 0, pinned: 0, trusted: 0, total: 0 }, ageSummary: { fresh: 0, aging: 0, stale: 0, current: 0, unknown: 0 }, error: err.message });
      }
      return;
    }

    // ── RCA API ──────────────────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/rca/history") {
      sendJson(res, 200, { history: getRCAHistory(), active: getActiveInvestigations().length });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/rca/investigate") {
      try {
        const body = await readJsonBody(req);
        let { namespace, pod } = body;
        if (!namespace && !pod) { sendJson(res, 400, { error: "namespace or pod required" }); return; }
        // Run in the selected cluster's context so RCA targets the right cluster.
        const result = await withClusterContext(url, async () => {
          // If only a pod name was given, locate which namespace it lives in —
          // so "investigate pod X" diagnoses THAT pod, not the whole cluster.
          if (pod && !namespace) {
            let located = null;
            try {
              const byName = await ocpGet(`/api/v1/pods?fieldSelector=metadata.name=${encodeURIComponent(pod)}&limit=5`);
              located = (byName.items || [])[0] || null;
            } catch { /* fall through to broad scan */ }
            if (!located) {
              try {
                const all = await ocpGet(`/api/v1/pods?limit=2000`);
                located = (all.items || []).find((p) => p.metadata?.name === pod)
                  || (all.items || []).find((p) => (p.metadata?.name || "").startsWith(pod)) || null;
              } catch { /* ignore */ }
            }
            if (!located) {
              const stem = pod.split("-").slice(0, -2).join("-") || pod;
              return { error: `Pod "${pod}" was not found in any namespace on this cluster. It may have been replaced — try: oc get pods -A | grep ${stem}` };
            }
            namespace = located.metadata.namespace;
            pod = located.metadata.name;
          }
          return pod ? await runRCA(namespace, pod) : await runNamespaceRCA(namespace);
        });
        if (result === null) { sendJson(res, 200, { error: "Selected cluster is not reachable for RCA." }); return; }
        sendJson(res, 200, result);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Compliance API ──────────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/compliance/results") {
      const results = getComplianceResults();
      sendJson(res, 200, results || { score: null, message: "No scan run yet. Trigger a scan first." });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/compliance/history") {
      sendJson(res, 200, { history: getComplianceHistory() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/compliance/scan") {
      try {
        const body = await readJsonBody(req);
        const results = await runComplianceScan(body || {});
        sendJson(res, 200, results);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // Post-deploy CIS verification scoped to ONE namespace. Runs the full CIS
    // scanner on the (selected) cluster and returns only the findings for the
    // requested namespace — the "closed-loop" security check for the App
    // Deployment Agent right after it deploys.
    if (req.method === "POST" && url.pathname === "/api/compliance/scan-namespace") {
      if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.1 })) return;
      try {
        const body = await readJsonBody(req);
        const ns = String(body.namespace || "").trim();
        if (!ns) { sendJson(res, 200, { error: "namespace is required" }); return; }
        const scan = await withClusterContext(url, async () => runComplianceScan({}));
        if (scan === null) { sendJson(res, 200, { error: "Selected cluster is not reachable for scanning." }); return; }
        const nsFindings = (scan.findings || []).filter((f) => f.namespace === ns);
        const issues = nsFindings.filter((f) => f.status && f.status !== "PASS");
        // CIS scanner taxonomy is critical / warning / info.
        const sev = { critical: 0, warning: 0, info: 0 };
        for (const f of issues) { const s = String(f.severity || "").toLowerCase(); if (s in sev) sev[s]++; }
        const failedControls = [...new Set(issues.map((f) => f.id))];
        const clean = issues.length === 0;
        const grade = clean ? "A" : sev.critical ? "F" : sev.warning ? "C" : "B";
        sendJson(res, 200, {
          namespace: ns,
          scannedAt: scan.scanTime || scan.timestamp || null,
          clean,
          grade,
          issueCount: issues.length,
          severity: sev,
          failedControls,
          findings: issues.slice(0, 40).map((f) => ({
            id: f.id, title: f.title, severity: f.severity, status: f.status,
            resource: f.resource, remediation: f.remediation,
          })),
        });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // CIS remediation — every control returns a guided plan (dry-run) with the
    // exact fix (manifest/command). Controls with a SAFE, namespace-scoped fix
    // (type "auto") can also be applied one-click → re-scan → audit-log.
    // Behavior-changing controls are "guided": copy the fix, review, apply.
    // No ServiceNow CR anywhere in this flow.
    if (req.method === "POST" && url.pathname === "/api/compliance/remediate") {
      if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.1 })) return;
      try {
        const body = await readJsonBody(req);
        const controlId = body.controlId || "";
        const dryRun = body.dryRun !== false;
        const latest = getComplianceResults();
        const findings = (latest?.findings || []).filter(f => f.id === controlId);
        const namespaces = [...new Set(findings.filter(f => f.namespace).map(f => f.namespace))];
        const ns0 = namespaces[0] || "<namespace>";
        const limitRange = (ns) => ({ apiVersion: "v1", kind: "LimitRange", metadata: { name: "mcp-default-limits", namespace: ns, labels: { "app.kubernetes.io/managed-by": "tcs-agentic-ai" } }, spec: { limits: [{ type: "Container", default: { cpu: "500m", memory: "512Mi" }, defaultRequest: { cpu: "100m", memory: "128Mi" } }] } });
        const baselineNetpol = (ns) => ({ apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", metadata: { name: "mcp-baseline-deny", namespace: ns, labels: { "app.kubernetes.io/managed-by": "tcs-agentic-ai" } }, spec: { podSelector: {}, policyTypes: ["Ingress", "Egress"], ingress: [{ from: [{ podSelector: {} }] }], egress: [{ to: [{ namespaceSelector: {} }] }, { ports: [{ protocol: "UDP", port: 53 }, { protocol: "TCP", port: 53 }] }] } });

        const REM = {
          "CIS-5.2.4": { type: "auto", title: "Apply default resource limits (LimitRange)",
            steps: ["Apply a LimitRange with default container cpu/memory limits & requests to each affected namespace.", "New/restarted pods inherit the defaults; roll deployments to apply to running pods."],
            manifest: () => namespaces.length ? limitRange(ns0) : null,
            apply: async () => { const applied = [], failed = []; for (const ns of namespaces) { const lr = limitRange(ns); try { await ocpPost(`/api/v1/namespaces/${ns}/limitranges`, lr); applied.push(ns); } catch { try { await ocpPatch(`/api/v1/namespaces/${ns}/limitranges/mcp-default-limits`, { spec: lr.spec }, "application/merge-patch+json"); applied.push(ns); } catch (e2) { failed.push({ namespace: ns, error: e2.message }); } } } return { appliedCount: applied.length, applied, failed }; } },
          "CIS-5.3.1": { type: "guided", title: "Add a baseline NetworkPolicy per namespace",
            steps: ["Create a default-deny NetworkPolicy that still allows same-namespace traffic and DNS.", "⚠ Review app connectivity — this changes network behavior before applying."],
            manifest: () => namespaces.length ? baselineNetpol(ns0) : null },
          "CIS-5.3.3": { type: "guided", title: "Use a dedicated ServiceAccount (not 'default')",
            steps: ["Create a dedicated ServiceAccount and bind it to the workload."],
            command: () => `oc create sa app-sa -n ${ns0}\noc set serviceaccount deployment/<name> app-sa -n ${ns0}` },
          "CIS-5.2.3": { type: "guided", title: "Remove hostNetwork",
            steps: ["Set spec.template.spec.hostNetwork: false and roll the workload.", "Use a Service/Route for access instead of the host network."],
            command: () => `oc patch deployment/<name> -n ${ns0} --type=merge \\\n  -p '{"spec":{"template":{"spec":{"hostNetwork":false}}}}'` },
          "CIS-5.2.1": { type: "guided", title: "Drop privileged securityContext",
            steps: ["Set securityContext.privileged: false and remove unneeded capabilities."],
            command: () => `oc patch deployment/<name> -n ${ns0} --type=json \\\n  -p '[{"op":"replace","path":"/spec/template/spec/containers/0/securityContext/privileged","value":false}]'` },
          "CIS-5.2.2": { type: "guided", title: "Remove hostPID / hostIPC",
            steps: ["Set spec.template.spec.hostPID: false and hostIPC: false, then roll the workload."],
            command: () => `oc patch deployment/<name> -n ${ns0} --type=merge \\\n  -p '{"spec":{"template":{"spec":{"hostPID":false,"hostIPC":false}}}}'` },
          "CIS-5.2.5": { type: "guided", title: "Add a readiness probe",
            steps: ["Add a readinessProbe to the container spec matching your app's health endpoint."],
            manifest: () => ({ readinessProbe: { httpGet: { path: "/healthz", port: 8080 }, initialDelaySeconds: 5, periodSeconds: 10 } }) },
          "CIS-5.5.1": { type: "guided", title: "Pin image to a specific tag/digest",
            steps: ["Replace ':latest' with a specific version tag, or pin to an immutable @sha256 digest."],
            command: () => `# find the running digest, then pin it:\noc get pod <pod> -n ${ns0} -o jsonpath='{.status.containerStatuses[0].imageID}'\noc set image deployment/<name> <container>=<repo>@sha256:<digest> -n ${ns0}` },
          "CIS-5.5.2": { type: "guided", title: "Use an approved registry",
            steps: ["Mirror the image into your approved/internal registry and update the workload image reference."],
            command: () => `oc set image deployment/<name> <container>=<approved-registry>/<repo>:<tag> -n ${ns0}` },
          "CIS-5.4.1": { type: "guided", title: "Mount secrets as files, not env vars",
            steps: ["Mount the Secret as a volume instead of exposing it via env — reduces exposure in process listings/logs."],
            command: () => `# add a secret volume + volumeMount to the workload, remove the secretKeyRef env entries` },
          "CIS-5.3.2": { type: "guided", title: "Avoid direct LoadBalancer exposure",
            steps: ["Expose the service via an Ingress/Route behind the cluster ingress instead of a LoadBalancer, or restrict source ranges."],
            command: () => `oc expose service <svc> -n ${ns0}   # create a Route instead of type=LoadBalancer` },
          "CIS-5.1.1": { type: "guided", title: "Restrict cluster-admin usage",
            steps: ["Replace broad cluster-admin bindings with least-privilege roles scoped to what the subject needs."],
            command: () => `oc get clusterrolebindings -o wide | grep cluster-admin   # review and tighten` },
        };

        const rem = REM[controlId];
        if (!rem) {
          sendJson(res, 200, { controlId, type: "guided", title: "Remediation guidance", steps: findings[0]?.remediation ? [findings[0].remediation] : ["Refer to the CIS benchmark guidance for this control."], affectedCount: findings.length, namespaces, applicable: false });
          return;
        }
        if (dryRun) {
          sendJson(res, 200, {
            dryRun: true, controlId, type: rem.type, title: rem.title,
            steps: rem.steps || [], command: rem.command ? rem.command() : null, manifest: rem.manifest ? rem.manifest() : null,
            affectedCount: findings.length, namespaces,
            resources: findings.slice(0, 50).map(f => ({ namespace: f.namespace, resource: f.resource })),
            applicable: rem.type === "auto",
            note: rem.type === "auto" ? "Safe, namespace-scoped change — one-click Apply available." : "Behavior-changing — copy the fix, review, and apply it yourself. No blind apply.",
          });
          return;
        }
        // Apply — only for safe "auto" controls
        if (rem.type !== "auto" || !rem.apply) {
          sendJson(res, 200, { applied: false, manual: true, controlId, message: "This control uses guided remediation — copy and apply the provided fix after review." });
          return;
        }
        const result = await rem.apply();
        if (featureFlags.pillar7AuditLog()) logAuditEvent({ command: `compliance-remediate ${controlId}`, dryRun: false, classification: "compliance-remediation", allowed: true, success: (result.failed || []).length === 0, durationMs: 0 }).catch(() => {});
        let rescan = null;
        try { const r = await runComplianceScan(); rescan = { score: r.score, grade: r.grade, totals: r.totals }; } catch {}
        sendJson(res, 200, { dryRun: false, controlId, ...result, rescan, note: "Applied. New/restarted pods comply immediately; roll affected deployments to apply to running pods now." });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Network Topology API ────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/network/topology") {
      try {
        const ns = url.searchParams.get("namespace");
        const result = ns ? await getNetworkTopology(ns) : await getClusterTopology();
        sendJson(res, 200, result);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // Per-namespace WORKLOAD topology (Route → Service → Workload → Pods) with
    // component health and cross-component error detection. Powers the
    // click-through topology popup from the Namespace Heatmap.
    if (req.method === "GET" && url.pathname === "/api/topology/namespace") {
      try {
        const ns = url.searchParams.get("namespace");
        if (!ns) { sendJson(res, 200, { error: "namespace query param is required" }); return; }
        const expand = url.searchParams.get("expand") === "1";
        const result = await withClusterContext(url, async () => getNamespaceTopology(ns, { expand }));
        if (result === null) { sendJson(res, 200, { error: "Selected cluster is not reachable." }); return; }
        sendJson(res, 200, result);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // AI root-cause narration for a namespace topology (Explain / highlight).
    if (req.method === "POST" && url.pathname === "/api/topology/explain") {
      if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.15 })) return;
      try { await handleTopologyExplainAPI(req, res); }
      catch (e) { if (!res.headersSent) sendJson(res, 500, { error: e.message }); }
      if (!res.headersSent) sendJson(res, 200, { error: "Explain unavailable." });
      return;
    }

    // Fix-from-node: rolling-restart a workload directly from the topology.
    if (req.method === "POST" && url.pathname === "/api/topology/remediate") {
      if (enforceRateLimit(req, res, { burst: 5, refillPerSec: 0.1 })) return;
      try {
        const body = await readJsonBody(req);
        const ns = body.namespace, name = body.name;
        const kind = String(body.kind || "").toLowerCase();
        const dryRun = body.dryRun !== false;
        const plural = kind === "statefulset" ? "statefulsets" : kind === "daemonset" ? "daemonsets" : kind === "deployment" ? "deployments" : null;
        if (!ns || !name || !plural) { sendJson(res, 200, { error: "Fix supports Deployment/StatefulSet/DaemonSet nodes only." }); return; }
        const out = await withClusterContext(url, async () => {
          const path = `/apis/apps/v1/namespaces/${ns}/${plural}/${name}`;
          let desired = 0, ready = 0;
          try {
            const w = await ocpGet(path);
            desired = kind === "daemonset" ? (w.status?.desiredNumberScheduled ?? 0) : (w.spec?.replicas ?? 0);
            ready = kind === "daemonset" ? (w.status?.numberReady ?? 0) : (w.status?.readyReplicas ?? 0);
          } catch (e) { return { error: `Could not read ${kind}/${name}: ${e.message}` }; }
          const healthy = desired > 0 && ready >= desired;
          const action = `Rolling restart ${kind}/${name} in ${ns}`;
          if (dryRun) return { dryRun: true, action, kind, name, namespace: ns, ready, desired, healthy };
          const patch = { spec: { template: { metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": new Date().toISOString() } } } } };
          await ocpPatch(path, patch, "application/strategic-merge-patch+json");
          return { dryRun: false, action, kind, name, namespace: ns, ready, desired, healthy };
        });
        if (out === null) { sendJson(res, 200, { error: "Selected cluster is not reachable." }); return; }
        if (out.error) { sendJson(res, 200, { error: out.error }); return; }
        if (out.dryRun === false && featureFlags.pillar7AuditLog()) logAuditEvent({ command: `topology-restart ${out.kind}/${out.name}`, dryRun: false, classification: "topology-remediation", allowed: true, success: true, durationMs: 0 }).catch(() => {});
        if (out.dryRun === false) fleetRemember({
          kind: "topology-fix",
          cluster: url.searchParams.get("cluster") || "local",
          namespace: out.namespace, workload: `${out.kind}/${out.name}`,
          symptom: (body.symptom || `${out.kind}/${out.name} unhealthy (${out.ready}/${out.desired} ready)`).slice(0, 300),
          action: out.action,
          outcome: "fix-applied",
        });
        sendJson(res, 200, out);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Fleet memory — stats & similarity recall (debug/UI surface) ──
    if (req.method === "GET" && url.pathname === "/api/memory/stats") {
      sendJson(res, 200, fleetMemoryStats());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/memory/recall") {
      const q = url.searchParams.get("q") || "";
      sendJson(res, 200, { query: q, hits: q ? fleetRecall(q, 5) : [] });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/network/exposed") {
      try { sendJson(res, 200, { services: await getExposedServices() }); }
      catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/network/unprotected") {
      try { sendJson(res, 200, { namespaces: await getUnprotectedNamespaces() }); }
      catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Capacity Forecast API ───────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/capacity/forecast") {
      try { sendJson(res, 200, await getCapacityForecast()); }
      catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/capacity/history") {
      sendJson(res, 200, { snapshots: getCapacityHistory() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/capacity/snapshot") {
      try { const snap = await captureCapacitySnapshot(); sendJson(res, 200, { ok: true, snapshot: snap }); }
      catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── SLO Tracker API ─────────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/slo/status") {
      try { sendJson(res, 200, { slos: await getSLOStatus() }); }
      catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/slo/list") {
      sendJson(res, 200, { slos: getAllSLOs() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/slo/define") {
      try {
        const body = await readJsonBody(req);
        const slo = await defineSLO(body);
        sendJson(res, 200, slo);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/slo/delete") {
      try {
        const body = await readJsonBody(req);
        await deleteSLO(body.id);
        sendJson(res, 200, { ok: true });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── RBAC API (namespace-scoped) ────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/rbac/roles") {
      sendJson(res, 200, { roles: getRoles(), userRoles: getAllUserRoles() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/rbac/assign") {
      try {
        const body = await readJsonBody(req);
        const ok = await setUserRole(body.username, body.role, body.namespaces);
        sendJson(res, ok ? 200 : 400, ok ? { ok: true } : { error: "Invalid role" });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Policy Engine API ───────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/policies") {
      sendJson(res, 200, { policies: getPolicies() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/policies") {
      try {
        const body = await readJsonBody(req);
        const policy = await createPolicy(body);
        logAuditTrailEvent({ type: "config_change", severity: "info", title: `Policy created: ${policy.name}`, details: { policyId: policy.id }, username: req.user?.name }).catch(() => {});
        sendJson(res, 201, policy);
      } catch (err) { sendJson(res, 400, { error: err.message }); }
      return;
    }
    {
      const policyMatch = url.pathname.match(/^\/api\/policies\/([^/]+)$/);
      if (policyMatch && req.method === "GET") {
        const p = getPolicy(decodeURIComponent(policyMatch[1]));
        if (p) sendJson(res, 200, p); else sendJson(res, 404, { error: "Policy not found" });
        return;
      }
      if (policyMatch && req.method === "PUT") {
        try {
          const body = await readJsonBody(req);
          const p = await updatePolicy(decodeURIComponent(policyMatch[1]), body);
          sendJson(res, 200, p);
        } catch (err) { sendJson(res, 400, { error: err.message }); }
        return;
      }
      if (policyMatch && req.method === "DELETE") {
        try {
          await deletePolicy(decodeURIComponent(policyMatch[1]));
          sendJson(res, 200, { ok: true });
        } catch (err) { sendJson(res, 400, { error: err.message }); }
        return;
      }
    }
    if (req.method === "POST" && url.pathname === "/api/policies/evaluate") {
      try {
        const body = await readJsonBody(req);
        const findings = await evaluatePolicies(body || {});
        sendJson(res, 200, { findings, count: findings.length });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/policies/cluster") {
      try {
        const policies = await getClusterPolicies();
        sendJson(res, 200, policies);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Notification Channels API ───────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/notifications/channels") {
      sendJson(res, 200, { channels: getChannels() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/notifications/channels") {
      try {
        const body = await readJsonBody(req);
        const ch = await createChannel(body);
        logAuditTrailEvent({ type: "config_change", severity: "info", title: `Notification channel created: ${ch.name}`, details: { channelId: ch.id, type: ch.type }, username: req.user?.name }).catch(() => {});
        sendJson(res, 201, ch);
      } catch (err) { sendJson(res, 400, { error: err.message }); }
      return;
    }
    {
      const chMatch = url.pathname.match(/^\/api\/notifications\/channels\/([^/]+)$/);
      if (chMatch && req.method === "PUT") {
        try {
          const body = await readJsonBody(req);
          const ch = await updateChannel(decodeURIComponent(chMatch[1]), body);
          sendJson(res, 200, ch);
        } catch (err) { sendJson(res, 400, { error: err.message }); }
        return;
      }
      if (chMatch && req.method === "DELETE") {
        try {
          await deleteChannel(decodeURIComponent(chMatch[1]));
          sendJson(res, 200, { ok: true });
        } catch (err) { sendJson(res, 400, { error: err.message }); }
        return;
      }
      const testMatch = url.pathname.match(/^\/api\/notifications\/channels\/([^/]+)\/test$/);
      if (testMatch && req.method === "POST") {
        try {
          const result = await testChannel(decodeURIComponent(testMatch[1]));
          sendJson(res, 200, result);
        } catch (err) { sendJson(res, 400, { error: err.message }); }
        return;
      }
    }
    if (req.method === "GET" && url.pathname === "/api/notifications/history") {
      sendJson(res, 200, { history: getNotificationHistory() });
      return;
    }

    // ── Audit Trail API ─────────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/audit-trail") {
      try {
        const filters = {
          type: url.searchParams.get("type") || undefined,
          severity: url.searchParams.get("severity") || undefined,
          namespace: url.searchParams.get("namespace") || undefined,
          username: url.searchParams.get("username") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          limit: parseInt(url.searchParams.get("limit") || "100", 10),
          offset: parseInt(url.searchParams.get("offset") || "0", 10),
        };
        const result = await queryAuditLog(filters);
        sendJson(res, 200, result);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/audit-trail/stats") {
      try {
        const days = parseInt(url.searchParams.get("days") || "30", 10);
        const stats = await getAuditStats(days);
        sendJson(res, 200, stats);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/audit-trail/export") {
      try {
        const filters = {
          type: url.searchParams.get("type") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        };
        const format = url.searchParams.get("format") || "json";

        // OCSF — the schema AWS, Splunk and CrowdStrike converged on. The
        // difference between an export a security team has to write a parser
        // for and one their platform already ingests.
        if (format === "ocsf") {
          const { toOcsf, queryAuditLog: q } = await import("./services/audit-log.js");
          const rows = await q({ ...filters, limit: 10000 });
          const entries = (rows?.events || []).map(toOcsf);
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Content-Disposition": "attachment; filename=audit-trail-ocsf.json",
          });
          res.end(JSON.stringify(entries, null, 2));
          return;
        }

        const data = await exportAuditLog(filters, format);
        if (format === "csv") {
          res.writeHead(200, { "Content-Type": "text/csv", "Content-Disposition": "attachment; filename=audit-trail.csv" });
          res.end(data);
        } else {
          sendJson(res, 200, typeof data === "string" ? JSON.parse(data) : data);
        }
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // Is the trail intact? The question a regulated review actually asks, and
    // one nothing could answer before the chain existed.
    if (req.method === "GET" && url.pathname === "/api/audit-trail/verify") {
      try {
        const { verifyAuditChain, auditRetentionDays } = await import("./services/audit-log.js");
        const result = await verifyAuditChain({
          limit: Math.min(50000, parseInt(url.searchParams.get("limit") || "5000", 10)),
        });
        sendJson(res, 200, { ...result, retentionDays: auditRetentionDays() });
      } catch (err) { sendJson(res, 500, { verified: null, error: err.message }); }
      return;
    }

    // ── Query Traces API ───────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/traces") {
      try {
        const filters = {
          limit: parseInt(url.searchParams.get("limit") || "50", 10),
          offset: parseInt(url.searchParams.get("offset") || "0", 10),
          conversationId: url.searchParams.get("conversationId") || undefined,
          agentId: url.searchParams.get("agentId") || undefined,
          fromDate: url.searchParams.get("from") || undefined,
          toDate: url.searchParams.get("to") || undefined,
        };
        const result = await getTraces(filters);
        sendJson(res, 200, result);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/traces/") && !url.pathname.includes("/stats") && !url.pathname.includes("/analytics")) {
      try {
        const traceId = decodeURIComponent(url.pathname.split("/api/traces/")[1]);
        const trace = await getTrace(traceId);
        if (!trace) return sendJson(res, 404, { error: "Trace not found" });
        sendJson(res, 200, trace);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/traces/stats") {
      try {
        const days = parseInt(url.searchParams.get("days") || "30", 10);
        const stats = await getTraceStats({ days });
        sendJson(res, 200, stats);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    // Which conversation spent which tokens — attribution, not aggregation.
    // The audit trail could already total tokens per agent; it could not say
    // that THIS question, on THIS date, cost this much.
    if (req.method === "GET" && url.pathname === "/api/telemetry/conversations") {
      try {
        const { getConversationUsage } = await import("./services/telemetry.js");
        sendJson(res, 200, await getConversationUsage({
          days: parseInt(url.searchParams.get("days") || "30", 10),
          limit: parseInt(url.searchParams.get("limit") || "100", 10),
        }));
      } catch (err) { sendJson(res, 500, { available: false, conversations: [], error: err.message }); }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/traces/analytics") {
      try {
        const days = parseInt(url.searchParams.get("days") || "30", 10);
        const analytics = await getAgentAnalytics({ days });
        sendJson(res, 200, analytics);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Incident Lifecycle Manager API ──────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/incidents") {
      try {
        const filters = {
          status: url.searchParams.get("status") || undefined,
          severity: url.searchParams.get("severity") || undefined,
          assignee: url.searchParams.get("assignee") || undefined,
          cluster: requestedCluster(url),
          limit: parseInt(url.searchParams.get("limit") || "50", 10),
          offset: parseInt(url.searchParams.get("offset") || "0", 10),
        };
        const result = await listIncidents(filters);
        sendJson(res, 200, result);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    // Register clean-up: close open incident records that are duplicates of a
    // newer one, or have had no activity for N days. GET previews; POST closes
    // (Admin). Records are kept as closed, with a note; ServiceNow is not touched.
    if (url.pathname === "/api/incidents/cleanup") {
      try {
        const IM = await import("./services/incident-manager.js");
        const days = Math.max(1, Math.min(365, parseInt(url.searchParams.get("olderThanDays") || "7", 10) || 7));
        const dup = url.searchParams.get("duplicates") !== "false";
        const cl = requestedCluster(url);
        if (req.method === "GET") return sendJson(res, 200, await IM.previewCleanup({ olderThanDays: days, duplicates: dup, cluster: cl }));
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        if (!checkPermission(req, "manage")) return sendJson(res, 403, { error: "Cleaning up the incident register needs the Admin role" });
        if (enforceRateLimit(req, res, { burst: 2, refillPerSec: 0.02 })) return;
        const body = await readJsonBody(req).catch(() => ({}));
        const bd = Math.max(1, Math.min(365, parseInt(body.olderThanDays || days, 10) || 7));
        const actor = req.user?.name || (getAuthMode() === "none" ? "admin" : "anonymous");
        const out = await IM.runCleanup({ olderThanDays: bd, duplicates: body.duplicates !== false, cluster: body.cluster || cl, actor });
        logAuditTrailEvent({ type: "action_taken", severity: "info", title: `Incident register cleaned up: ${out.closed} records closed (${out.duplicates} duplicates, ${out.stale} with no activity for ${bd}+ days)`, details: { ...out, olderThanDays: bd }, username: actor, source: "incident-manager" }).catch(() => {});
        return sendJson(res, 200, out);
      } catch (err) { return sendJson(res, 500, { error: err.message }); }
    }
    if (req.method === "GET" && url.pathname === "/api/incidents/stats") {
      try {
        const days = parseInt(url.searchParams.get("days") || "30", 10);
        const incCluster = requestedCluster(url);
        const fs = await (await import("./services/ai-ops-reset.js")).lastReset(incCluster).catch(() => null);
        sendJson(res, 200, { ...(await getLifecycleIncidentStats({ days, cluster: incCluster, since: fs?.at || null })), since: fs?.at || null });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/incidents") {
      try {
        const body = await readJsonBody(req);
        const incident = await declareIncident({
          title: body.title,
          description: body.description,
          severity: body.severity || "sev3",
          affectedNamespaces: body.affectedNamespaces || [],
          affectedServices: body.affectedServices || [],
          linkedAlerts: body.linkedAlerts || [],
          declaredBy: body.declaredBy || "dashboard",
          cluster: body.cluster || url.searchParams.get("cluster") || "local",
        });
        sendJson(res, 201, incident);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    const incMatch = url.pathname.match(/^\/api\/incidents\/(INC-[^/]+)$/);
    if (incMatch && req.method === "GET") {
      try {
        const incident = await getIncident(incMatch[1]);
        if (!incident) return sendJson(res, 404, { error: "Not found" });
        sendJson(res, 200, incident);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (incMatch && req.method === "PATCH") {
      try {
        const body = await readJsonBody(req);
        const actor = body.actor || "dashboard";
        const patch = { ...body };
        delete patch.actor;
        const updated = await updateIncident(incMatch[1], patch, actor);
        sendJson(res, 200, updated);
      } catch (err) { sendJson(res, 400, { error: err.message }); }
      return;
    }
    const incResolveMatch = url.pathname.match(/^\/api\/incidents\/(INC-[^/]+)\/resolve$/);
    if (incResolveMatch && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const updated = await resolveIncident(incResolveMatch[1], {
          actor: body.actor || "dashboard",
          resolutionNote: body.resolutionNote,
          rootCause: body.rootCause,
        });
        sendJson(res, 200, updated);
      } catch (err) { sendJson(res, 400, { error: err.message }); }
      return;
    }
    const incCloseMatch = url.pathname.match(/^\/api\/incidents\/(INC-[^/]+)\/close$/);
    if (incCloseMatch && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const updated = await closeIncident(incCloseMatch[1], {
          actor: body.actor || "dashboard",
          postmortem: body.postmortem,
        });
        sendJson(res, 200, updated);
      } catch (err) { sendJson(res, 400, { error: err.message }); }
      return;
    }
    const incTimelineMatch = url.pathname.match(/^\/api\/incidents\/(INC-[^/]+)\/timeline$/);
    if (incTimelineMatch && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const updated = await addTimelineEvent(incTimelineMatch[1], {
          actor: body.actor || "dashboard",
          action: body.action || "note",
          note: body.note || "",
        });
        sendJson(res, 200, updated);
      } catch (err) { sendJson(res, 400, { error: err.message }); }
      return;
    }

    // ── Change Timeline API ─────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/change-timeline") {
      try {
        const filters = {
          namespace: url.searchParams.get("namespace") || undefined,
          sources: url.searchParams.get("sources") ? url.searchParams.get("sources").split(",") : undefined,
          severity: url.searchParams.get("severity") || undefined,
          fromDate: url.searchParams.get("from") || undefined,
          toDate: url.searchParams.get("to") || undefined,
          limit: parseInt(url.searchParams.get("limit") || "100", 10),
          offset: parseInt(url.searchParams.get("offset") || "0", 10),
        };
        const result = await getChangeTimelineUnified(filters);
        sendJson(res, 200, result);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/change-timeline/correlate") {
      try {
        const ts = url.searchParams.get("ts") || new Date().toISOString();
        const windowMinutes = parseInt(url.searchParams.get("windowMin") || "15", 10);
        const result = await correlateAroundTime({ timestamp: ts, windowMinutes });
        sendJson(res, 200, result);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/change-timeline/stats") {
      try {
        const days = parseInt(url.searchParams.get("days") || "7", 10);
        sendJson(res, 200, await getChangeTimelineStats({ days }));
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Compliance Framework Profiles API ───────────────────────────
    if (req.method === "GET" && url.pathname === "/api/compliance/frameworks") {
      try {
        sendJson(res, 200, { frameworks: getFrameworkList() });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    const fwMatch = url.pathname.match(/^\/api\/compliance\/frameworks\/([^/]+)$/);
    if (fwMatch && req.method === "GET") {
      try {
        const fw = getFramework(fwMatch[1]);
        if (!fw) return sendJson(res, 404, { error: "Framework not found" });
        const cisResults = getComplianceResults();
        const cisFindings = cisResults?.findings || [];
        // Whether a scan RAN is the thing the evaluator cannot infer: the
        // scanner reports failures, so "no findings" means either "nothing is
        // wrong" or "nobody looked", and only this layer knows which.
        const evaluation = evaluateFramework(fwMatch[1], cisFindings, {
          scanned: Boolean(cisResults), scanTime: cisResults?.scanTime || null,
        });
        sendJson(res, 200, { framework: fw, evaluation });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/compliance/frameworks-summary") {
      try {
        const cisResults = getComplianceResults();
        const cisFindings = cisResults?.findings || [];
        sendJson(res, 200, {
          scanned: Boolean(cisResults),
          scanTime: cisResults?.scanTime || null,
          results: evaluateAllFrameworks(cisFindings, {
            scanned: Boolean(cisResults), scanTime: cisResults?.scanTime || null,
          }),
        });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── ChatOps API (inbound Slack/Teams) ──────────────────────────
    if (req.method === "POST" && url.pathname === "/api/chatops/slack/command") {
      try {
        const bodyText = await new Promise((resolve, reject) => {
          let data = ""; req.on("data", (c) => data += c); req.on("end", () => resolve(data)); req.on("error", reject);
        });
        const sig = req.headers["x-slack-signature"];
        const ts = req.headers["x-slack-request-timestamp"];
        if (process.env.SLACK_SIGNING_SECRET && !verifySlackSignature(bodyText, sig, ts, process.env.SLACK_SIGNING_SECRET)) {
          return sendJson(res, 401, { error: "Invalid signature" });
        }
        const params = new URLSearchParams(bodyText);
        const parsedBody = Object.fromEntries(params.entries());
        const reply = await handleSlackSlashCommand(parsedBody);
        sendJson(res, 200, reply);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/chatops/slack/interactive") {
      try {
        const bodyText = await new Promise((resolve, reject) => {
          let data = ""; req.on("data", (c) => data += c); req.on("end", () => resolve(data)); req.on("error", reject);
        });
        const sig = req.headers["x-slack-signature"];
        const ts = req.headers["x-slack-request-timestamp"];
        if (process.env.SLACK_SIGNING_SECRET && !verifySlackSignature(bodyText, sig, ts, process.env.SLACK_SIGNING_SECRET)) {
          return sendJson(res, 401, { error: "Invalid signature" });
        }
        const params = new URLSearchParams(bodyText);
        const payload = JSON.parse(params.get("payload") || "{}");
        const reply = await handleSlackInteraction(payload);
        sendJson(res, 200, reply);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/chatops/teams/action") {
      try {
        const body = await readJsonBody(req);
        const reply = await handleTeamsAction(body);
        sendJson(res, 200, reply);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Prometheus SLO Config API ───────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/prometheus/status") {
      try {
        const status = await getPrometheusStatus();
        sendJson(res, 200, status);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prometheus/configure") {
      try {
        const body = await readJsonBody(req);
        const url2 = await setPrometheusUrl(body.url);
        sendJson(res, 200, { ok: true, url: url2 });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Document-Driven Deployment API ──────────────────────────────
    // Async parse jobs — avoids HAProxy route timeout on long LLM calls
    if (req.method === "POST" && url.pathname === "/api/deploy/upload") {
      try {
        const ct = req.headers["content-type"] || "";
        let docBuffer, format, providerOpts = {};
        if (ct.includes("multipart/form-data")) {
          const raw = await readRawBody(req);
          const parts = parseMultipart(raw, ct);
          const filePart = parts.find((p) => p.filename);
          if (!filePart) { sendJson(res, 400, { error: "No file uploaded" }); return; }
          docBuffer = filePart.data;
          format = filePart.filename.endsWith(".docx") ? "docx" : "text";
          const optsPart = parts.find((p) => p.name === "providerOpts");
          if (optsPart) { try { providerOpts = JSON.parse(optsPart.data.toString()); } catch {} }
        } else {
          const body = await readJsonBody(req);
          providerOpts = body.providerOpts || {};
          if (body.document) {
            if (body.format === "docx") {
              docBuffer = Buffer.from(body.document, "base64");
              format = "docx";
            } else {
              docBuffer = body.document;
              format = "text";
            }
          } else {
            sendJson(res, 400, { error: "No document provided" });
            return;
          }
        }
        // Parse doc immediately (fast), then queue LLM extraction async
        const parsed = format === "docx" ? await parseDocx(docBuffer) : parseMarkdownText(String(docBuffer));
        const parseId = "parse-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
        _parseJobs.set(parseId, { status: "extracting", sectionCount: parsed.sections.length });
        // Return immediately so the HTTP connection isn't held through the LLM call
        sendJson(res, 202, { parseId, status: "extracting", sectionCount: parsed.sections.length });
        console.log("[deploy] Parse job", parseId, "started, provider:", providerOpts.provider, "sections:", parsed.sections.length);
        // Run LLM extraction in background
        extractAIS(parsed, providerOpts)
          .then(({ intent, missingFields, confidence }) => {
            console.log("[deploy] Parse job", parseId, "completed, confidence:", confidence, "missing:", missingFields.length);
            _parseJobs.set(parseId, { status: "done", intent, missingFields, confidence, sectionCount: parsed.sections.length });
          })
          .catch((err) => {
            console.error("[deploy] Parse job", parseId, "FAILED:", err.message);
            _parseJobs.set(parseId, { status: "error", error: err.message });
          });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // SOP Runner (Phase A) — compile an SOP doc/text into a preview plan
    if (req.method === "POST" && url.pathname === "/api/sop/compile") {
      if (enforceRateLimit(req, res, { burst: 6, refillPerSec: 0.2 })) return;
      try {
        const ct = req.headers["content-type"] || "";
        let sopText = "", llmOpts = {};
        if (ct.includes("multipart/form-data")) {
          const raw = await readRawBody(req);
          const parts = parseMultipart(raw, ct);
          const filePart = parts.find((p) => p.filename);
          if (filePart) {
            const parsed = filePart.filename.endsWith(".docx")
              ? await parseDocx(filePart.data)
              : parseMarkdownText(filePart.data.toString());
            sopText = (parsed.sections || []).map(s => `${s.heading || ""}\n${s.text || s.content || ""}`).join("\n") || parsed.text || filePart.data.toString();
          }
          const optsPart = parts.find((p) => p.name === "llmOpts");
          if (optsPart) { try { llmOpts = JSON.parse(optsPart.data.toString()); } catch {} }
        } else {
          const body = await readJsonBody(req);
          sopText = body.text || body.document || "";
          llmOpts = body.llmOpts || {};
        }
        if (!sopText.trim()) { sendJson(res, 400, { error: "No SOP text or file provided" }); return; }
        const plan = await compileSOPPlan(sopText, llmOpts);
        sendJson(res, 200, plan);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // SOP Runner (Phase B) — execute a compiled plan (dry-run or apply)
    if (req.method === "POST" && url.pathname === "/api/sop/execute") {
      if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.1 })) return;
      await withClusterContext(url, async () => { await handleSOPExecuteAPI(req, res); });
      return;
    }
    // SOP Runner — roll back resources created by a prior execution
    if (req.method === "POST" && url.pathname === "/api/sop/rollback") {
      if (enforceRateLimit(req, res, { burst: 4, refillPerSec: 0.1 })) return;
      await withClusterContext(url, async () => { await handleSOPRollbackAPI(req, res); });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/deploy/parse-status") {
      const parseId = url.searchParams.get("id");
      if (!parseId) { sendJson(res, 400, { error: "id parameter required" }); return; }
      const job = _parseJobs.get(parseId);
      if (!job) { sendJson(res, 404, { error: "Parse job not found" }); return; }
      sendJson(res, 200, { parseId, ...job });
      if (job.status === "done" || job.status === "error") {
        setTimeout(() => _parseJobs.delete(parseId), 300_000);
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/deploy/preview") {
      try {
        const body = await readJsonBody(req);
        if (!body.intent) { sendJson(res, 400, { error: "intent (AIS) is required" }); return; }
        const { manifests, summary } = generateManifests(body.intent);
        const yamlStr = renderYaml(manifests);
        const perTier = manifests.map((m) => ({ kind: m.kind, name: m.name, yaml: renderSingleYaml(m) }));
        sendJson(res, 200, { summary, manifests: perTier, fullYaml: yamlStr });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/deploy/apply") {
      try {
        const body = await readJsonBody(req);
        if (!body.intent) { sendJson(res, 400, { error: "intent (AIS) is required" }); return; }
        const { manifests } = generateManifests(body.intent);
        const deployId = createDeployment(body.intent, manifests);
        sendJson(res, 202, { deployId, status: "accepted", message: "Deployment queued" });
        executeDeployment(deployId).catch((err) => console.error("[deploy] execution failed:", err.message));
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/deploy/status") {
      const deployId = url.searchParams.get("id");
      if (!deployId) { sendJson(res, 400, { error: "id parameter required" }); return; }
      const dep = await getDeploymentAnywhere(deployId);
      if (!dep) { sendJson(res, 404, { error: "Deployment not found" }); return; }
      sendJson(res, 200, dep);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/deploy/rollback") {
      try {
        const body = await readJsonBody(req);
        if (!body.deployId) { sendJson(res, 400, { error: "deployId required" }); return; }
        const result = await rollbackDeployment(body.deployId);
        sendJson(res, 200, result);
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/deploy/list") {
      sendJson(res, 200, { deployments: await listDeploymentsAnywhere(20) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/deploy/chat-action") {
      try {
        const body = await readJsonBody(req);
        const { action, parseId, field, value, tierName, corrections } = body;
        const job = parseId ? _parseJobs.get(parseId) : null;

        if (action === "show-yaml" && job?.intent) {
          const { manifests, summary } = generateManifests(job.intent);
          const yamlStr = renderYaml(manifests);
          const perManifest = manifests.map((m) => ({ kind: m.kind, name: m.name, yaml: renderSingleYaml(m) }));
          sendJson(res, 200, { action: "show-yaml", yaml: yamlStr, manifests: perManifest, summary });
          return;
        }

        if (action === "update-field" && job?.intent) {
          if (tierName) {
            const tier = job.intent.tiers?.find((t) => t.name === tierName);
            if (tier && field) {
              if (field === "replicas.min") { tier.replicas = tier.replicas || {}; tier.replicas.min = parseInt(value, 10) || 1; }
              else if (field === "replicas.max") { tier.replicas = tier.replicas || {}; tier.replicas.max = parseInt(value, 10) || 1; }
              else if (field === "image") tier.image = value;
              else if (field === "port") tier.port = parseInt(value, 10);
              else if (field === "role") tier.role = value;
              else if (field.startsWith("resources.")) { tier.resources = tier.resources || {}; tier.resources[field.split(".")[1]] = value; }
              else if (field.startsWith("storage.")) { tier.storage = tier.storage || {}; tier.storage[field.split(".")[1]] = value; }
              else tier[field] = value;
            }
          } else {
            if (field === "appName") job.intent.appName = value;
            else if (field === "namespace") job.intent.namespace = value;
            else if (field === "targetPlatform") job.intent.targetPlatform = value;
            else if (field === "environment") job.intent.environment = value;
          }
          const missingFields = validateAIS(job.intent);
          const confidence = calculateConfidence(job.intent, missingFields);
          job.missingFields = missingFields;
          job.confidence = confidence;
          _parseJobs.set(parseId, job);
          sendJson(res, 200, { action: "updated", intent: job.intent, missingFields, confidence });
          return;
        }

        if (action === "deploy" && job?.intent) {
          const { manifests } = generateManifests(job.intent);
          const deployId = createDeployment(job.intent, manifests);
          sendJson(res, 202, { action: "deploying", deployId, status: "accepted" });
          executeDeployment(deployId).catch((err) => console.error("[deploy] execution failed:", err.message));
          return;
        }

        if (action === "get-intent" && job?.intent) {
          sendJson(res, 200, { intent: job.intent, missingFields: job.missingFields, confidence: job.confidence });
          return;
        }

        sendJson(res, 400, { error: "Invalid action or no active parse job" });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/deploy/re-analyze") {
      try {
        const body = await readJsonBody(req);
        const { parseId, corrections, providerOpts: pOpts } = body;
        const job = parseId ? _parseJobs.get(parseId) : null;
        if (!job || !job.intent) { sendJson(res, 400, { error: "No active parse job" }); return; }

        // Apply corrections to the intent
        if (corrections && typeof corrections === "object") {
          for (const [key, val] of Object.entries(corrections)) {
            if (key === "tiers" && Array.isArray(val)) {
              // Merge tier corrections
              for (const tc of val) {
                const existing = job.intent.tiers?.find((t) => t.name === tc.name);
                if (existing) Object.assign(existing, tc);
              }
            } else {
              job.intent[key] = val;
            }
          }
        }

        const missingFields = validateAIS(job.intent);
        const confidence = calculateConfidence(job.intent, missingFields);
        job.missingFields = missingFields;
        job.confidence = confidence;
        _parseJobs.set(parseId, job);
        sendJson(res, 200, { intent: job.intent, missingFields, confidence });
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Export API ──────────────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/export/report") {
      try {
        const type = url.searchParams.get("type") || "summary";
        const exportCluster = url.searchParams.get("cluster");
        if (exportCluster && exportCluster !== "local") {
          const cached = getAgentCachedResponse(exportCluster, "/api/cluster/summary", { skipFreshnessCheck: true });
          return sendJson(res, 200, { cluster: exportCluster, clusterHealth: cached?.summary || {}, source: "agent-cache" });
        }
        const report = {};
        if (type === "summary" || type === "all") {
          report.clusterHealth = _liveState?.summary || {};
          report.appChanges = { watchedNamespaces: getWatchedNamespaces().length, pendingChanges: getChangeLog().filter(e => !e.acknowledged).length };
          report.changeHistory = getChangeHistory().slice(0, 50);
        }
        if (type === "compliance" || type === "all") {
          report.compliance = getComplianceResults();
        }
        if (type === "vulnerabilities" || type === "all") {
          report.vulnerabilities = getScanHistory().slice(0, 10);
        }
        if (type === "capacity" || type === "all") {
          try { report.capacity = await getCapacityForecast(); } catch {}
        }
        if (type === "slo" || type === "all") {
          try { report.slo = await getSLOStatus(); } catch {}
        }
        report.generatedAt = new Date().toISOString();
        report.reportType = type;
        const format = url.searchParams.get("format") || "json";
        if (format === "csv") {
          const csvLines = ["Section,Key,Value"];
          const flatten = (obj, prefix) => {
            for (const [k, v] of Object.entries(obj || {})) {
              if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, `${prefix}.${k}`);
              else csvLines.push(`"${prefix}","${k}","${Array.isArray(v) ? v.length + ' items' : v}"`);
            }
          };
          flatten(report, "report");
          res.writeHead(200, { "Content-Type": "text/csv", "Content-Disposition": `attachment; filename=mcp-report-${type}-${Date.now()}.csv` });
          res.end(csvLines.join("\n"));
        } else {
          sendJson(res, 200, report);
        }
      } catch (err) { sendJson(res, 500, { error: err.message }); }
      return;
    }

    // ── Docs download ──────────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/docs/download") {
      try {
        const docName = url.searchParams.get("doc") || "hld-lld";
        const docMap = {
          "hld-lld": "TCS-Agentic-AI-HLD-LLD-Design.docx",
          "network-arch": "TCS-Agentic-AI-Multi-Cluster-Network-Architecture.docx",
          "product-overview": "TCS-Agentic-AI-Product-Overview.docx",
          "customer-benefits": "TCS-Agentic-AI-Customer-Benefits.docx",
          "mcp-comparison": "TCS-Agentic-AI-vs-Official-MCP-Comparison.docx",
          // Markdown, read in the browser rather than downloaded. The registry
          // has always advertised a catalogDoc URL; it pointed at ?file= while
          // this route reads ?doc=, and the catalog was not in the map either,
          // so the one link telling another team how to connect was a 404.
          "agent-catalog": "AGENT-CATALOG.md",
          "start-here": "START-HERE.md",
        };
        const fileName = docMap[docName];
        if (!fileName) { sendJson(res, 404, { error: "Unknown document: " + docName, available: Object.keys(docMap) }); return; }
        const filePath = resolve("docs", fileName);
        const fileData = await readFile(filePath);
        const isMd = fileName.endsWith(".md");
        res.writeHead(200, {
          "Content-Type": isMd
            ? "text/plain; charset=utf-8"
            : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          // Markdown opens in the tab; a .docx is still a download.
          ...(isMd ? {} : { "Content-Disposition": `attachment; filename="${fileName}"` }),
          "Content-Length": fileData.length,
        });
        res.end(fileData);
      } catch (err) {
        if (err.code === "ENOENT") sendJson(res, 404, { error: "Document not generated yet. Run: node docs/gen-hld-lld-doc.js" });
        else sendJson(res, 500, { error: err.message });
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/docs/list") {
      const docs = [
        { id: "hld-lld", title: "HLD & LLD Architecture Design", description: "Complete high-level and low-level design with architecture diagrams" },
        { id: "network-arch", title: "Multi-Cluster Network Architecture", description: "Network connectivity, firewall rules, DNS, and TLS requirements" },
        { id: "product-overview", title: "Product Overview", description: "TCS Agentic AI product capabilities and features" },
        { id: "customer-benefits", title: "Customer Benefits", description: "Business value and ROI analysis" },
        { id: "mcp-comparison", title: "MCP Comparison", description: "TCS Agentic AI vs Official MCP feature comparison" },
      ];
      sendJson(res, 200, { docs });
      return;
    }

    // Dashboard REST API — /api/...
    if (url.pathname.startsWith("/api/")) {
      const _cl = url.searchParams.get("cluster");

      // In control mode, data-plane endpoints for the local cluster require
      // the hub-cluster MCP agent to be running. Without it, return 503 so the
      // dashboard shows "Deploy Agent" instead of stale/in-process data.
      if (MCP_MODE === "control" && (!_cl || _cl === "local") && DATA_PLANE_ENDPOINTS.has(url.pathname) && !hasSpoke(HUB_AGENT_CLUSTER)) {
        return sendJson(res, 503, { agentRequired: true, message: "MCP agent not deployed — run deploy/mcp/deploy.sh with --cluster-name hub-cluster" });
      }

      if (_cl && _cl !== "local") {
        const cached = getAgentCachedResponse(_cl, url.pathname);
        if (cached) { sendJson(res, 200, cached); return; }
      }
      const _isLocalCacheable = (!_cl || _cl === "local") && LOCAL_CACHEABLE.has(url.pathname);
      if (_isLocalCacheable) {
        const lc = getLocalCache(url.pathname);
        if (lc) { sendJson(res, 200, lc); return; }
      }
      try {
        const _cachePath = _isLocalCacheable ? url.pathname : null;
        const _proxyRes = _cachePath ? Object.create(res, {
          writeHead: { value: function(code, ...a) { this._code = code; return res.writeHead(code, ...a); } },
          end: { value: function(data) { if ((!this._code || this._code === 200) && data) { try { setLocalCache(_cachePath, JSON.parse(data)); } catch {} } return res.end(data); } },
        }) : res;
        const result = await withClusterContext(url, () => handleDashboardAPI(url.pathname, req, _proxyRes));
        if (result === null && _cl) {
          const cached = getAgentCachedResponse(_cl, url.pathname, { skipFreshnessCheck: true });
          if (cached) { sendJson(res, 200, cached); return; }
          if (!res.headersSent) sendJson(res, 503, { error: "Remote cluster data is not available. The agent may not be reporting or the cluster is unreachable.", source: "none" });
          return;
        }
      } catch (err) {
        if (_cl && _cl !== "local") {
          const cached = getAgentCachedResponse(_cl, url.pathname, { skipFreshnessCheck: true });
          if (cached) { sendJson(res, 200, cached); return; }
        }
        if (!res.headersSent) sendJson(res, _cl ? 503 : 500, { error: _cl ? "Remote cluster request failed" : err.message });
      }
      return;
    }

    // SSE stream — new session
    if (req.method === "GET" && url.pathname === "/sse") {
      const transport = new SSEServerTransport("/message", res);
      const server = createMcpServer({ name: req.user?.name || (getAuthMode() === "none" ? "admin" : "mcp-client"), can: (p) => checkPermission(req, p), reader: sopReader(req) });

      sessions.set(transport.sessionId, { server, transport });
      res.on("close", () => {
        sessions.delete(transport.sessionId);
      });

      await server.connect(transport);
      return;
    }

    // Message endpoint — route to the correct session
    if (req.method === "POST" && url.pathname === "/message") {
      const sessionId = url.searchParams.get("sessionId");
      const session = sessions.get(sessionId);
      if (!session) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid or expired session" }));
        return;
      }
      await session.transport.handlePostMessage(req, res);
      return;
    }

    // Dashboard is now a separate pod (nginx + React). The MCP server is API-only.
    // If dashboard files still exist in the image (backward compat), serve them.
    // In spoke mode, return a JSON pointer to the hub dashboard.
    if (req.method === "GET" && MCP_MODE === "spoke") {
      const hubUrl = process.env.HUB_URL || process.env.HUB_SERVER_URL;
      if (hubUrl && !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/sse") && !url.pathname.startsWith("/message") && !url.pathname.startsWith("/mcp/") && url.pathname !== "/healthz" && url.pathname !== "/readyz") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ mode: "spoke", hubUrl, message: "This is a spoke MCP server. Access the dashboard at the hub." }));
        return;
      }
    }
    if (req.method === "GET" && (MCP_MODE === "hub" || MCP_MODE === "control") && !url.pathname.startsWith("/api/")) {
      // In the separated architecture, dashboard is served by nginx.
      // If someone hits the MCP server directly (not through nginx), return API info.
      if (url.pathname === "/" || url.pathname === "/index.html") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          service: "TCS Agentic AI — MCP Server",
          mode: MCP_MODE,
          version: "1.2.0",
          message: "This is the API server. Access the dashboard via the tcs-dashboard service/route.",
          endpoints: { health: "/healthz", spokeStatus: "/api/spoke/status", agentStatus: "/api/agent/status" },
        }));
        return;
      }
    }
    // Backward compatibility: serve dashboard files if they exist in the image
    if (req.method === "GET") {
      const DASHBOARD_DIR = process.env.DASHBOARD_DIR || resolve(process.cwd(), "dashboard");
      const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
      const COMPRESSIBLE = new Set([".html", ".css", ".js", ".json", ".svg"]);
      // React app at / — legacy app moved to /old-app.
      // React SPA assets live under dashboard/app/ and are served for all non-API routes.
      let filePath;
      if (url.pathname === "/old-app" || url.pathname === "/old-app/") filePath = "index.html";
      else if (url.pathname.startsWith("/old-app/")) filePath = url.pathname.replace(/^\/old-app\//, "");
      else if (url.pathname === "/" || url.pathname === "/index.html") filePath = "app/index.html";
      else if (url.pathname.startsWith("/assets/")) filePath = "app" + url.pathname;
      else filePath = url.pathname.replace(/^\//, "");

      if (!startSSE._gzCache) startSSE._gzCache = new Map();
      const gzCache = startSSE._gzCache;

      try {
        const full = resolve(DASHBOARD_DIR, filePath);
        if (!full.startsWith(DASHBOARD_DIR)) throw new Error("forbidden");
        const data = await readFile(full);
        const ext = extname(full);
        const ct = MIME[ext] || "application/octet-stream";
        const acceptGzip = (req.headers["accept-encoding"] || "").includes("gzip");

        if (acceptGzip && COMPRESSIBLE.has(ext)) {
          let cached = gzCache.get(full);
          if (!cached || cached.srcLen !== data.length) {
            const gz = gzipSync(data, { level: 6 });
            cached = { gz, srcLen: data.length, etag: '"' + createHash("md5").update(gz).digest("hex") + '"' };
            gzCache.set(full, cached);
          }
          if (req.headers["if-none-match"] === cached.etag) {
            res.writeHead(304); res.end(); return;
          }
          res.writeHead(200, {
            "Content-Type": ct,
            "Content-Encoding": "gzip",
            "Cache-Control": ext === ".html" ? "no-cache, must-revalidate" : "public, max-age=86400",
            "Vary": "Accept-Encoding",
            "ETag": cached.etag,
          });
          res.end(cached.gz);
        } else {
          res.writeHead(200, {
            "Content-Type": ct,
            "Cache-Control": ext === ".html" ? "no-cache, must-revalidate" : "public, max-age=86400",
          });
          res.end(data);
        }
        return;
      } catch {
        // SPA fallback: serve the React app entry for any unknown route
        try {
          const spaPath = url.pathname.startsWith("/old-app") ? "index.html" : "app/index.html";
          const full = resolve(DASHBOARD_DIR, spaPath);
          const data = await readFile(full);
          const acceptGzip = (req.headers["accept-encoding"] || "").includes("gzip");
          if (acceptGzip) {
            let cached = gzCache.get(full);
            if (!cached || cached.srcLen !== data.length) {
              const gz = gzipSync(data, { level: 6 });
              cached = { gz, srcLen: data.length, etag: '"' + createHash("md5").update(gz).digest("hex") + '"' };
              gzCache.set(full, cached);
            }
            if (req.headers["if-none-match"] === cached.etag) {
              res.writeHead(304); res.end(); return;
            }
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Encoding": "gzip", "Cache-Control": "no-cache, must-revalidate", "Vary": "Accept-Encoding", "ETag": cached.etag });
            res.end(cached.gz);
          } else {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache, must-revalidate" });
            res.end(data);
          }
          return;
        } catch { /* fall through to 404 */ }
      }
    }

    // Fallback
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
   } catch (err) {
    console.error(`[server] Unhandled error on ${req.method} ${req.url}:`, err?.stack || err);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `${err.message} [at ${(err.stack || "").split("\n")[1]?.trim() || "unknown"}]` }));
    }
   }
  }));

  // Warm-load the Agent Registry so /.well-known/agent.json is fast on first hit.
  loadAgents().then((list) => {
    console.error(`  Agent Registry:   ${list.length} agents loaded`);
  }).catch(() => {});

  _httpServer = httpServer;
  // Pre-deployment checks as an OpenShift admission webhook: HTTPS on 8443 with the
  // service-serving certificate (deploy/dashboard/manifests/precheck-webhook.yaml).
  // Only POST /admission/precheck is served here; it decides, it never changes anything.
  (async () => {
    const dir = process.env.PRECHECK_TLS_DIR || "/etc/precheck-tls";
    try {
      const fs = await import("node:fs");
      if (!fs.existsSync(`${dir}/tls.crt`) || !fs.existsSync(`${dir}/tls.key`)) return;
      const https = await import("node:https");
      const srv = https.createServer({ cert: fs.readFileSync(`${dir}/tls.crt`), key: fs.readFileSync(`${dir}/tls.key`) }, async (req, res) => {
        if (req.method !== "POST" || !req.url.startsWith("/admission/precheck")) { res.writeHead(404); return res.end(); }
        let body = "", size = 0;
        req.on("data", (c) => { size += c.length; if (size < 3 * 1024 * 1024) body += c; });
        req.on("end", async () => {
          let review = null;
          try { review = JSON.parse(body); } catch { res.writeHead(400); return res.end(); }
          const out = await precheckAdmission(review);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(out));
        });
      });
      srv.listen(Number(process.env.PRECHECK_TLS_PORT) || 8443, "0.0.0.0", () => console.error(`  Pre-deployment checks: admission webhook on https :${Number(process.env.PRECHECK_TLS_PORT) || 8443}`));
    } catch (e) { console.error("[precheck] admission listener:", e.message); }
  })();
  httpServer.listen(PORT, "0.0.0.0", () => {
    console.error(`TCS Agentic AI — MCP Gateway · Control Plane`);
    console.error(`  Server running on http://0.0.0.0:${PORT}`);
    console.error(`  MCP Gateway:      GET  /sse (tool routing to all clusters)`);
    console.error(`  MCP Message:      POST /message?sessionId=<id>`);
    console.error(`  Per-agent MCP:    GET  /mcp/<agent-id>/sse`);
    console.error(`  Agent discovery:  GET  /.well-known/agent.json`);
    console.error(`  Agent registry:   GET  /api/agents`);
    console.error(`  Agent heartbeat:  POST /api/agent/heartbeat`);
    console.error(`  OpenAPI spec:     GET  /openapi.yaml`);
    console.error(`  MCP Hub:          GET  /api/hub/servers`);
    console.error(`  Hub Tools:        GET  /api/hub/tools`);
    console.error(`  Orchestrator:     POST /api/hub/orchestrate`);
    console.error(`  Health check:     GET  /healthz`);
  });

  // Backfill historical CRs from executed_actions audit trail (one-time on startup)
  setTimeout(async () => {
    try {
      const r = await backfillFromAuditTrail();
      if (r && r.imported > 0) console.log(`[cr-backfill] Imported ${r.imported} historical CR(s) (${r.skipped} already tracked)`);
    } catch (e) {}
  }, 5000);

  // Background CR status sync — every 4 hours
  setInterval(async () => {
    try {
      const results = await syncAllPendingCRs();
      if (results && results.some(r => r.changed)) {
        console.log("[cr-sync] Updated:", results.filter(r => r.changed).map(r => r.ticketId + "→" + r.newStatus).join(", "));
      }
    } catch (e) {}
  }, 4 * 60 * 60 * 1000);

  // Daily cleanup of old CRs (90+ days)
  setInterval(async () => {
    try { await cleanupOldCRs(90); } catch (e) {}
  }, 24 * 60 * 60 * 1000);

  // Background upgrade session poller — checks CR status and upgrade progress
  const UPGRADE_POLL_INTERVAL = 60_000; // 60 seconds

  async function pollUpgradeSessions() {
    try {
      const { listSessions, stepCheckCRStatus, stepCheckUpgradeProgress, checkStageTimeouts } = await import("./services/upgrade-orchestrator.js");
      const timedOut = await checkStageTimeouts();
      if (timedOut.length > 0) {
        console.log(`[upgrade-poller] ${timedOut.length} session(s) timed out:`, timedOut.map(t => `${t.sessionId}@${t.state}`).join(", "));
      }
      const sessions = listSessions();
      for (const s of sessions) {
        try {
          if (s.state === "CR_SUBMITTED" && s.crTicketId) {
            const result = await stepCheckCRStatus(s.id);
            if (result?.status === "approved") {
              console.log(`[upgrade-poller] CR ${s.crTicketId} approved for ${s.cluster}`);
            }
          }
          if (s.state === "EXECUTING" || s.state === "MONITORING") {
            await stepCheckUpgradeProgress(s.id);
          }
        } catch (err) {
          console.error(`[upgrade-poller] Session ${s.id}: ${err.message}`);
        }
      }
    } catch {}
  }

  _upgradePollTimer = setInterval(pollUpgradeSessions, UPGRADE_POLL_INTERVAL);
  // Upgrade assessments: follow change approval and re-run before the window / on a new patch (every 30 min).
  setInterval(pollUpgradeAssessments, Number(process.env.UPGRADE_ASSESSMENT_POLL_MS) || 30 * 60_000).unref?.();
  // App templates: scheduled catalog sync (APP_TEMPLATES_SYNC_MINUTES) and onboarding pull-request status.
  setInterval(pollAppTemplates, 5 * 60_000).unref?.();
  // Certificate requests: DigiCert orders, cert-manager issuance, TLS verification.
  setInterval(pollCertRequests, 2 * 60_000).unref?.();
  // Node rollouts: every pool roll watched (upgrades and config changes); a long stall raises one incident.
  setInterval(pollRollouts, Number(process.env.ROLLOUT_POLL_MS) || 60_000).unref?.();
  setInterval(linkRolloutIncidents, 2 * 60_000).unref?.();
  // Upgrades in progress: follow them even when nobody has the chat open.
  setInterval(async () => {
    try {
      const STORE = await import("./services/upgrade-assessment-store.js");
      const RUN = await import("./services/upgrade-run.js");
      for (const a of await STORE.listAssessments({ limit: 50 })) {
        if (!a.execution?.startedAt || a.execution.completedAt) continue;
        if (String(process.env.MCP_MODE || "").toLowerCase() === "spoke" ? a.cluster !== STORE.storeCluster("local") : !(a.cluster === "local" || hasCredentials(a.cluster) || hasActiveChannel(a.cluster))) continue;
        await RUN.refreshProgress(a.id, { k: upgradeK(a.cluster === STORE.storeCluster("local") ? "local" : a.cluster) }).catch(() => {});
      }
    } catch (e) { console.error("[upgrade-progress]", e.message); }
  }, 3 * 60_000).unref?.();

  // ── Autonomous incident loop ────────────────────────────────────────────
  // Runs the threshold detector on a schedule and (a) closes incidents whose
  // condition self-resolved, (b) opens incidents for eligible new breaches when
  // INCIDENT_AUTO_ACT is enabled. Detection is always safe/read-only; only the
  // promotion half is gated. This is what makes the flow need no human trigger.
  const INCIDENT_POLL_INTERVAL = parseInt(process.env.INCIDENT_POLL_INTERVAL_MS || "120000", 10);

  async function pollIncidentDetections() {
    if (!featureFlags.incidentAutoDetect()) return;
    try {
      const { detectIncidents } = await import("./services/incident-detector.js");
      const { reconcileSelfHealed, reconcileExternalClosures, autoPromoteDetections } = await import("./services/incident-orchestrator.js");
      const result = await detectIncidents();

      // 1. Self-heal first, so a condition that cleared never gets re-opened.
      const healed = await reconcileSelfHealed(result.activeSignatures || [], { cluster: "local" });
      if (healed.length) {
        console.log(`[incident-loop] self-healed & closed: ${healed.map(h => h.incidentNumber || h.id).join(", ")}`);
      }

      // 1b. Tickets an admin closed directly in ServiceNow — stop tracking them
      // so the queue reflects reality and a recurrence can open a fresh ticket.
      // One incident per problem: archive duplicates already open (all clusters).
      try {
        const { mergeDuplicateSessions } = await import("./services/incident-orchestrator.js");
        const dups = await mergeDuplicateSessions();
        if (dups.length) console.log(`[incident-loop] ${dups.length} duplicate incident(s) merged into the one already open`);
        // The root cause must come from AI: retry the ones that fell back to rules.
        const { retryMissingAI } = await import("./services/incident-orchestrator.js");
        const re = await retryMissingAI();
        const got = re.filter((r) => r.aiAnalysed && r.updated);
        if (got.length) console.log(`[incident-loop] AI root cause found on retry for ${got.length} incident(s)`);
        // Investigate waiting incidents (new, or older than 30 min), two per tick.
        if (MCP_MODE !== "spoke") {
          const { listSessions: LS } = await import("./services/incident-orchestrator.js");
          const due = (await LS({ cluster: "all" })).filter((x) => ["awaiting_approval", "escalated"].includes(x.state) && (!x.investigation || Date.now() - Date.parse(x.investigation.at) > 30 * 60_000)).slice(0, 2);
          for (const x of due) await runInvestigation(x).catch((e) => console.error(`[investigation] ${x.id}: ${e.message}`));
          // Fix plan from the SOP library (RAG): new incidents, and again when the library changed.
          const LIBV = (await import("./services/sop-library.js")).libraryVersion();
          const toPlan = (await LS({ cluster: "all" })).filter((x) => ["awaiting_approval", "escalated"].includes(x.state) && (!x.sopPlan || x.sopPlan.library !== LIBV || Date.now() - Date.parse(x.sopPlan.at) > 6 * 3600_000)).slice(0, 2);
          for (const x of toPlan) await sopPlanFor(x).catch((e) => console.error(`[sop-plan] ${x.id}: ${e.message}`));
          await sopDraftsFromFixes().catch((e) => console.error("[sop-draft]", e.message));
          await sopUpdatesFromIncidents().catch((e) => console.error("[sop-update]", e.message));
          // ServiceNow tickets that were not raised the first time.
          await (await import("./services/incident-orchestrator.js")).retryTickets().then((r) => { const ok = r.filter((x) => x.incidentNumber); if (ok.length) console.log(`[tickets] raised on retry: ${ok.map((x) => x.incidentNumber).join(", ")}`); }).catch((e) => console.error("[tickets]", e.message));
          // Retrieval quality test: daily, and after the library changes.
          const runsQ = await (await import("./services/sop-library.js")).getEval("runs", []).catch(() => []);
          const lastQ = runsQ?.[runsQ.length - 1];
          if (Date.now() - _sopQualityTried > 3600_000 && (!lastQ || Date.now() - Date.parse(lastQ.at) > 24 * 3600_000 || (lastQ.library && lastQ.library.version !== LIBV && Date.now() - Date.parse(lastQ.at) > 10 * 60_000))) {
            await sopQualityRun().catch((e) => console.error("[sop-quality]", e.message));
          }
        }
      } catch (e) { console.error("[incident-loop] duplicate merge:", e.message); }
      // 1c. Incidents about a namespace, workload or node that was deleted: close
      //     them now (any cluster), instead of waiting for the stale expiry.
      if (MCP_MODE !== "spoke") {
        try {
          const { closeGone } = await import("./services/incident-orchestrator.js");
          const gone = await closeGone();
          if (gone.length) console.log(`[incident-loop] closed — resource deleted: ${gone.map((g) => `${g.incidentNumber || g.id} (${g.resourceGone?.detail || ""})`).join(", ")}`);
        } catch (e) { console.error("[incident-loop] deleted-resource check:", e.message); }
      }
      const extClosed = await reconcileExternalClosures();
      if (extClosed.length) {
        console.log(`[incident-loop] closed in ServiceNow by a human: ${extClosed.map(s => s.incidentNumber || s.id).join(", ")}`);
      }

      // 2. Open incidents for eligible breaches (INCIDENT_AUTO_ACT, on by default).
      //    Agents leave this to the hub, which keeps the incidents and tickets.
      if (MCP_MODE !== "spoke") {
        const promo = await autoPromoteDetections(result.incidents || [], { cluster: "local" });
        if (promo.enabled && promo.promoted.length) {
          console.log(`[incident-loop] auto-raised: ${promo.promoted.map(p => `${p.incidentNumber || p.sessionId}(${p.state})`).join(", ")}`);
        }
        // 3. Every other connected cluster: detect there, raise and self-heal here.
        await pollRemoteClusters({ detectIncidents, reconcileSelfHealed, autoPromoteDetections });
      }
    } catch (e) {
      console.error(`[incident-loop] ${e.message}`);
    }
  }

  async function pollRemoteClusters({ detectIncidents, reconcileSelfHealed, autoPromoteDetections }) {
    let names = Object.keys(getAllSpokes() || {});
    try { const CC = await import("./utils/cluster-credentials.js"); names = [...names, ...((await CC.list()) || []).map((c) => c.name || c.clusterName || c)]; } catch { /* none */ }
    names = [...new Set(names.filter((n) => typeof n === "string" && n && !sameCluster(n, "local")))];
    for (const c of names) {
      try {
        const r = await withClusterContext(new URL(`http://hub/?cluster=${encodeURIComponent(c)}`), async () => {
          const result = await detectIncidents({ cluster: c });
          const healed = await reconcileSelfHealed(result.activeSignatures || [], { cluster: c });
          const promo = await autoPromoteDetections(result.incidents || [], { cluster: c });
          return { healed, promo };
        });
        if (r?.promo?.promoted?.length) console.log(`[incident-loop] ${c}: auto-raised ${r.promo.promoted.map((p) => p.incidentNumber || p.sessionId).join(", ")}`);
        if (r?.healed?.length) console.log(`[incident-loop] ${c}: self-healed & closed ${r.healed.map((h) => h.incidentNumber || h.id).join(", ")}`);
      } catch (e) { console.error(`[incident-loop] ${c}: ${e.message}`); }
    }
  }

  setInterval(pollIncidentDetections, INCIDENT_POLL_INTERVAL);

  // Reload config on SIGHUP (e.g. after ConfigMap update)
  process.on("SIGHUP", () => {
    console.error("[SIGHUP] Reloading configuration...");
    try { loadConfig(); } catch (e) { console.error("[SIGHUP] config reload failed:", e.message); }
    initSafety();
  });
}

// ---------------------------------------------------------------------------
// Entry point — choose transport based on MCP_TRANSPORT env var
// Default: "sse" when KUBERNETES_SERVICE_HOST is set, otherwise "stdio"
// ---------------------------------------------------------------------------
const mode =
  process.env.MCP_TRANSPORT ||
  (process.env.KUBERNETES_SERVICE_HOST ? "sse" : "stdio");

let _httpServer = null;
let _upgradePollTimer = null;
function gracefulShutdown(signal) {
  console.error(`[${signal}] Shutting down gracefully...`);
  if (_upgradePollTimer) clearInterval(_upgradePollTimer);
  if (_httpServer) _httpServer.close(() => console.error("[shutdown] HTTP server closed"));
  setTimeout(() => { console.error("[shutdown] Forcing exit"); process.exit(0); }, 10_000);
}
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

process.on("uncaughtException", (err) => {
  console.error("[FATAL] Uncaught exception:", err.message);
  console.error(err.stack);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  console.error("[FATAL] Unhandled promise rejection:", reason instanceof Error ? reason.message : reason);
  if (reason instanceof Error) console.error(reason.stack);
});

if (mode === "sse") {
  startSSE().catch((err) => {
    console.error("Fatal error starting MCP server (SSE):", err);
    process.exit(1);
  });
} else {
  startStdio().catch((err) => {
    console.error("Fatal error starting MCP server (stdio):", err);
    process.exit(1);
  });
}
