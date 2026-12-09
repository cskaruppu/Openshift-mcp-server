import { useMemo } from "react";
import { useClusterQuery } from "../../hooks/useClusterQuery";
import { useActiveCluster } from "../../store/clusterStore";
import { useViewStore } from "../../store/viewStore";
import { selectNeeds } from "../intel/NeedsYou";

// Dashboard → Needs you strip: the state of AI Intelligence in one line, each part
// opening the page where you act. Same data and selection as the Needs you tab
// (shared query cache), so the counts always match. When nothing needs a person
// it shrinks to one calm line.

const clean = (t = "") => String(t).replace(/\s*\(\+\d+ related signals?\)\s*$/, "");

export function NeedsYouStrip() {
  const cluster = useActiveCluster();
  const openIntel = useViewStore((s) => s.openIntel);
  const { data: sessData } = useClusterQuery("/api/intelligence/incident-sessions", { refetchInterval: 15_000 });
  const { data: detectData } = useClusterQuery("/api/intelligence/detected-incidents", { refetchInterval: 60_000 });
  const { data: fc } = useClusterQuery("/api/intelligence/forecast?summary=1", { refetchInterval: 120_000 });
  const sessions = sessData?.sessions || [];
  const n = useMemo(() => selectNeeds(sessions, detectData?.incidents || []), [sessions, detectData]);
  if (!sessData) return null;
  const day = Date.now() - 86400000;
  const resolved = sessions.filter((s) => s.resolvedAt && !s.expired && Date.parse(s.resolvedAt) >= day);
  const auto = resolved.filter((s) => s.autoApproved).length;
  const soon = fc?.counts?.soon || 0;
  const name = cluster === "local" ? "this cluster" : cluster;
  const first = n.shown[0];
  const fixing = n.fixing[0];

  if (!n.shown.length && !n.fixing.length && !soon) {
    return (
      <button className="nys-calm" onClick={() => openIntel("needs")}>
        <i aria-hidden="true" /><b>All calm on {name}</b>
        <span>· nothing waiting · nothing predicted in the next 24 h{resolved.length ? ` · ${resolved.length} resolved today` : ""}</span>
        <em>AI Intelligence →</em>
      </button>
    );
  }
  const Cell = ({ tone, value, line1, line2, go, label }) => (
    <button className={"nys-cell " + tone} onClick={go}>
      <b>{value}</b><span>{line1}{line2 && <small>{line2}</small>}</span><em>{label} →</em>
    </button>
  );
  return (
    <div className="nys" role="region" aria-label="Needs you">
      <div className="nys-t">Needs you</div>
      {n.shown.length > 0 && <Cell tone="r" value={n.shown.length} line1={`decision${n.shown.length === 1 ? "" : "s"} waiting`} line2={first && `${first.severity || ""} ${clean(first.title)}`.trim()} go={() => openIntel("needs")} label="Needs you" />}
      {n.fixing.length > 0 && <Cell tone="b" value={n.fixing.length} line1={`fix${n.fixing.length === 1 ? "" : "es"} running`} line2={fixing?.verifyProgress ? `verifying ${fixing.verifyProgress.attempt} of ${fixing.verifyProgress.of}` : clean(fixing?.title)} go={() => openIntel("needs")} label="Needs you" />}
      {soon > 0 && <Cell tone="v" value={soon} line1="predicted in the next 24 h" go={() => openIntel("prevent", "comingup")} label="Prevent" />}
      <Cell tone="g" value={resolved.length} line1="resolved today" line2={auto ? `${auto} automatically` : null} go={() => openIntel("incidents", "all")} label="Incidents" />
    </div>
  );
}
