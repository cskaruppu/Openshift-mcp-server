import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { raiseTicket, retryTickets } from "../../src/services/incident-orchestrator.js";

describe("ServiceNow ticket for an incident", () => {
  it("records why there is no ticket when ServiceNow is not connected", async () => {
    delete process.env.SERVICENOW_INSTANCE; delete process.env.SERVICENOW_URL;
    const s = { id: "t1", severity: "SEV-1", title: "OOMKilled — mlflow/mlflow-server", signature: "oomKilled:mlflow:mlflow-server", state: "awaiting_approval" };
    await raiseTicket(s, { manual: true });
    assert.equal(s.incidentNumber, undefined);
    assert.match(s.incidentError, /ServiceNow is not connected/);
  });
  it("low-severity incidents say they do not raise a ticket", async () => {
    const s = { id: "t2", severity: "SEV-4", title: "x", signature: "a:b:c", state: "triaged" };
    await raiseTicket(s);
    assert.match(s.ticketSkipped, /SEV-4 incidents do not raise a ticket/);
  });
  it("retries nothing while ServiceNow is not connected", async () => {
    assert.deepEqual(await retryTickets(), []);
  });
});
