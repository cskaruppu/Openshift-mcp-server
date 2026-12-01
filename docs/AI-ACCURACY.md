# AI Chat accuracy: grounded answers, model routing, nightly score

## 1. Every AI answer is checked against the data read

After the AI writes an answer, every specific fact in it (pod, node, namespace
and deployment names, error codes, ticket ids, counted numbers, versions) is
looked up in the data actually read for that answer: the cluster snapshot and
every tool result. General explanations and commands in code blocks are not
checked.

- Not streamed (API): sentences with an unsupported fact are **removed**, and
  the answer says so.
- Streamed (the console): the text is already on screen, so unsupported
  sentences are **struck through** with ⚠ and listed under the answer.
- Under each answer, a **Grounded** card: facts verified, where each was read,
  the steps the AI took (tool, arguments, time), the model, when the data was
  read.

`CHAT_GROUNDING=on` (default) · `flag` (never remove, only mark) · `off`.

## 2. A deeper model for hard questions

Root cause ("why", "failing", "crash", "pending", "OOM"), upgrades, capacity,
planning and what-ifs go to the **deep** model; everything else to the normal
one. Set on the hub (agents reach it through the LLM relay):

| Variable | Example |
|---|---|
| `CHAT_DEEP_PROVIDER` | `azure`, `anthropic`, `openai` |
| `CHAT_DEEP_AZURE_DEPLOYMENT` or `CHAT_DEEP_MODEL` | your deployment / model name |
| `CHAT_DEEP_API_URL` | endpoint, if different from the normal one |
| `CHAT_DEEP_API_KEY` | from a Secret |

Unset = deep questions use the normal model. `CHAT_MODEL_ROUTING=off` disables
routing.

## 3. Live questions are answered fresh

Answers about the cluster's current state are no longer served from the 60 s
cache; only general explanations are. `CHAT_CACHE_LIVE=on` restores the old
behaviour.

## 4. Nightly accuracy score (AI Intelligence → Automation → AI accuracy)

Each cluster's agent writes golden questions whose correct answer is worked
out from its own cluster at run time, so they never go stale: node count,
version, degraded operators, pods per namespace, failing pods and why,
replicas, images, blast radius, things that do not exist (it must say it
cannot find them), how-to. They are asked through the real AI Chat and scored:
correct, partial or wrong; statements the checker caught; answer time.

- Runs nightly (`AI_QUALITY_HOUR`, default 1, server time;
  `AI_QUALITY_NIGHTLY=off` to stop) and with **Run now**.
- `AI_QUALITY_MAX_QUESTIONS` (default 150) per cluster;
  `AI_QUALITY_CONCURRENCY` (default 2). Each question is one AI Chat answer,
  so this is the nightly cost to plan for.
- Every 👎 in AI Chat lands in the review list with the question and answer;
  write what a correct answer must contain and click **Add** to put it in
  the golden set.
- Agents need the latest image (`/api/ai-eval/run`); history and the review
  list are kept on the hub.
