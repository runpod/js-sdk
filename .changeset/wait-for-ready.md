---
'@runpod/typescript-api-sdk': minor
---

Add `waitForPod` and `waitForEndpoint`. A create, start or update returns as soon as the API accepts it: a Pod reports `RUNNING` before its image is pulled, and an endpoint has no worker up yet. `waitForPod(client, podId)` polls until the Pod is `RUNNING` and reports its container runtime; `startedAfter` ignores the previous container's runtime after a start or restart. `waitForEndpoint(client, endpointId, minWorkers)` polls until `minWorkers` workers run the current configuration, so it also waits for a rollout after an update. Both take `timeoutMs`, `intervalMs`, `signal` and `onProgress`, and reject with a `WaitError` whose `kind` is `timeout`, `interrupted`, `not_found`, `terminal` or `api`.
