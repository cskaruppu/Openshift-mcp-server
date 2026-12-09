import { create } from "zustand";

/**
 * Active top-level view (dashboard | audit | chat | intelligence).
 * Kept separate from cluster state so switching views never changes the cluster
 * context, and switching clusters never changes the view.
 */
export const useViewStore = create((set) => ({
  // Links from Teams / Slack / ServiceNow (?intel=incident&session=… or ?intel=prevent) open AI Intelligence.
  activeView: (() => { try { return new URLSearchParams(window.location.search).get("intel") ? "intelligence" : "dashboard"; } catch { return "dashboard"; } })(),
  setActiveView: (view) => set({ activeView: view }),
  // Open AI Intelligence on a given page, e.g. openIntel("incidents", "signals", "alerts").
  intelTarget: null,
  openIntel: (tab, sub = null, inner = null) => set({ activeView: "intelligence", intelTarget: { tab, sub, inner, at: Date.now() } }),
  clearIntelTarget: () => set({ intelTarget: null }),
}));
