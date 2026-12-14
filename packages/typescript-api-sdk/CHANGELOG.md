# @runpod/typescript-api-sdk

## 2.2.0

### Minor Changes

- 4901f8d: Add production API types for pod stop times and restart policies. Include idempotency keys for pod and endpoint creation, data center storage prices, and global volume conflict responses.

### Patch Changes

- a623b25: `updatePod`'s description, `UpdatePodMounts`, and the `disk` field now state explicitly that any `mounts` change (mounting, moving, or unmounting a volume) restarts the pod's container immediately, wiping its ephemeral container disk with no confirmation step. Previously this was undocumented: only the unrelated fact that `disk` is "wiped on restart" was stated, with no mention that a mount change is itself a restart. Docs-only change, no schema shape or type change.

## 2.1.0

### Minor Changes

- 6a90d16: Add `waitForPod` and `waitForEndpoint`. A create, start or update returns as soon as the API accepts it: a Pod reports `RUNNING` before its image is pulled, and an endpoint has no worker up yet. `waitForPod(client, podId)` polls until the Pod is `RUNNING` and reports its container runtime; `startedAfter` ignores the previous container's runtime after a start or restart. `waitForEndpoint(client, endpointId, minWorkers)` polls until `minWorkers` workers run the current configuration, so it also waits for a rollout after an update. Both take `timeoutMs`, `intervalMs`, `signal` and `onProgress`, and reject with a `WaitError` whose `kind` is `timeout`, `interrupted`, `not_found`, `terminal` or `api`.

## 2.0.0

### Major Changes

- bd7ed62: 2.0.0: `runpod-sdk` and `@runpod/typescript-api-sdk` now release together from `runpod/js-sdk`, always at the same version.

  `@runpod/typescript-api-sdk` is the typed REST v2 client generated from the OpenAPI spec. It has no breaking changes from 0.11.0. The jump from 0.11.0 to 2.0.0 aligns its version with `runpod-sdk`.

  `runpod-sdk` re-exports everything from `@runpod/typescript-api-sdk` and keeps the Serverless job client. Breaking changes from 1.x:

  - Node.js 20 or later is required. The package ships ESM and CommonJS builds.
  - Requests use the built-in `fetch`. The `ramda` and `xior` dependencies are gone.
  - An HTTP error now throws `RunpodServerlessError`, with `status`, `statusText` and `body`, in place of the `xior` error.
  - The exported `run`, `runSync`, `status`, `stream`, `health` and `purgeQueue` functions are no longer curried. Call them with all arguments. `statusSync` and `cancel` are now exported too.
  - `runSync` no longer logs each poll to the console.

  New in `runpod-sdk`: `runpod.api` is a typed REST v2 client for pods, endpoints, templates, network volumes, and more. The `endpoint(id)` methods keep their 1.x names and arguments.

### Minor Changes

- bd7ed62: Resync the vendored v2 OpenAPI spec with production as of 2026-12-02 and regenerate the SDK schema. New: the external volumes API (`/v2/external-volumes`, S3-backed mounts). Pod, mount, billing and CPU type schemas gained fields. Nothing was removed.

## 0.11.0

### Minor Changes

- b91cef0: Resync the vendored v2 OpenAPI spec with production as of 2026-12-01 and regenerate the SDK schema.

  Update run: https://github.com/runpod/js-sdk/actions/runs/46618209251

## 0.10.0

### Minor Changes

- 449b817: Sync the v2 spec with production (2026-11-24). New catalog operations: `listCatalogSkills`, `getCatalogSkill`, `getCatalogSkillReadme`, `getCatalogSkillVariant`, `listCatalogRepos`, `getCatalogRepo`, `getCatalogRepoReadme` and `getCatalogTemplate`. `listPublicTemplates` now takes search, filter, order and pagination parameters, and returns a `pagination` block next to `templates`. `listGpuTypes` and `getGpuType` take `minVcpuCountPerGpu` and `minRamPerGpu`. The shared README response component is renamed from `TemplateReadme` to `Readme`. No operation, schema or field is removed.
- fe523e0: `@runpod/typescript-api-sdk` now releases from `runpod/js-sdk`. Releases up to 0.9.0 were published from `runpod/runpod-mcp`. The package now also ships the v2 OpenAPI spec as `spec/openapi.yaml`, so consumers can generate from the same spec.

## 0.9.0

### Minor Changes

- 9ba5bbf: Resync the vendored v2 OpenAPI spec with production as of 2026-11-18 and regenerate the SDK schema and the tools.

  New tools: `get-template-readme` and `get-public-template-readme` return a template's README as Markdown. `list-tags`, `get-tag`, `create-tag`, `update-tag`, `delete-tag`, `list-tag-resources`, `attach-tag-resource` and `detach-tag-resource` manage tags on resources. `get-balance` returns the account balance, `get-account-limits` returns the account limits, and `update-registry` replaces a container registry credential's username and password.

  `create-pod`, `create-endpoint` and `update-endpoint` take the updated request schemas from production.

  Breaking SDK type change: `components['schemas']['TagFilterKey']` is renamed to `TagKey`, following the production spec. Replace each `components['schemas']['TagFilterKey']` reference with `components['schemas']['TagKey']`. The shape is the same.

## 0.8.0

### Minor Changes

- 02d28f6: Resync the v2 spec. New tools: `get-account` (the ID and email of the account the API key belongs to), and `list-queued-pods`, `get-queued-pod` and `delete-queued-pod` (cancel) for Pods queued for deploy-when-available. `create-pod` takes a `queue` option that queues the Pod when its GPU has no capacity. `create-cluster` now accepts `registry` for a private image.

## 0.7.0

### Minor Changes

- 7c58f5b: Add `exec-pod`: run one command in a running Pod's container and get stdout, stderr and the exit code back, with no SSH setup (REST v2 `POST /v2/pods/{id}/exec`). The tool description covers background jobs for long downloads, the 25-second limit, and the 404/409 answers while a new Pod starts. Resync the v2 spec from production; the new signup routes are excluded from the tool surface.

## 0.6.0

### Minor Changes

- ba8ae08: Resync the vendored v2 OpenAPI spec with production as of 2026-11-05 and regenerate the SDK schema and the tools. Adds 31 tools: organization groups, roles, invites and member updates and removal, cost centers, and endpoint cold-start, request and worker metrics. A pod's mounts now take up to 4 network volumes and 1 global volume. The `filters` query parameter on the pod, cluster, endpoint and network volume list routes is left out until the client can send JSON query parameters.

## 0.5.0

### Minor Changes

- 4c51d2a: Resync the vendored v2 OpenAPI spec with production as of 2026-10-27 and regenerate the SDK schema and the tools. Adds `list-organization-users` and `get-organization-user`, documents the 413 response on list operations, and requires a non-empty mount `path`.

## 0.4.0

### Minor Changes

- a274524: Generate the tools from the TypeScript SDK's patched copy of the v2 spec, now that the SDK lives in this repository. Argument examples use a placeholder AWS account ID and `changeme` instead of `hunter2` as the example Jupyter password, several argument descriptions drop internal or version-relative wording, and input schemas no longer carry the `x-enum-varnames` code-generation hint.

  Resync the shared spec with production after rebasing, adding the audit logs operation to the SDK's generated types.

## 0.3.0

### Minor Changes

- 5f36649: Resync the vendored production spec and regenerate the types. Adds the global-volume operations (`/v2/global-volumes` list, create, get, update, delete) and `GET /v2/organization`, `global` mounts on pods, `mounts` on endpoints, and the `pagination` block on the cluster and network-volume list responses. All additive upstream, so existing calls keep their current types. `listClusters` and `listNetworkVolumes` now return one page (default `limit` 1000) instead of every resource; follow `pagination.nextCursor` until `hasNextPage` is false.

## 0.2.0

### Minor Changes

- 71be666: Resync the vendored production spec and regenerate the types. Adds cursor
  pagination on the list endpoints (`cursor` and `limit` query parameters, and a
  `pagination` block carrying `nextCursor` and `hasNextPage` on the response) and
  the account-secrets paths. Both are additive upstream, so existing calls keep
  their current types.

## 0.1.1

### Patch Changes

- Update the README installation instructions now that the SDK is available on npm.

## 0.1.0

### Minor Changes

- 23de1a8: Initial TypeScript SDK for Runpod REST API v2, with generated request and response types, configurable retries, and ESM and CommonJS support. Includes whole-operation deadlines, structured rate-limit metadata, and a bounded SSE log-event iterator.
