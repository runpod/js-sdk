// Readiness waits: a create, start or update is answered as soon as the change
// is scheduled, so these helpers poll until a pod or endpoint is usable.

import type { RunpodClient } from "./index.js";
import type { components } from "./generated/schema.js";

export type Pod = components["schemas"]["Pod"];
export type ListEndpointWorkersResponse = components["schemas"]["ListEndpointWorkersResponse"];

export const DEFAULT_WAIT_TIMEOUT_MS = 600_000;
export const DEFAULT_WAIT_INTERVAL_MS = 5_000;

// How long a run of consecutive 404s lasts before a wait gives up. A resource
// that was seen gets a short grace, so one short read is not taken as a
// deletion; one never seen gets longer, since a fresh id can lag behind the
// create. They are durations, not read counts, so intervalMs does not change
// them; at least MIN_MISSES consecutive reads must have missed either way.
const GONE_AFTER_MS = 10_000;
const UNKNOWN_AFTER_MS = 60_000;
const MIN_MISSES = 2;

// Largest delay setTimeout accepts; above it the timer fires at once.
const MAX_TIMER_MS = 2_147_483_647;

/** Outcome of one poll. */
export interface WaitState {
  /** Whether the resource is usable. */
  ready: boolean;
  /** Short note on the current state, e.g. "image pulling or container starting". */
  detail: string;
  /** Milliseconds since the wait started. */
  elapsedMs: number;
}

export interface WaitOptions {
  /** Wait budget in ms. Default 10 minutes. Must be positive and at most 2147483647 (RangeError otherwise). */
  timeoutMs?: number;
  /** Delay between polls in ms. Default 5 seconds. Must be positive and at most 2147483647 (RangeError otherwise). */
  intervalMs?: number;
  /** Cancels the wait. Aborting ends it as "interrupted"; a deadline (a TimeoutError reason, as AbortSignal.timeout gives) ends it as "timeout". */
  signal?: AbortSignal;
  /** Called after every poll, including the last one. */
  onProgress?: (state: WaitState) => void;
}

export interface WaitForPodOptions extends WaitOptions {
  /**
   * Accept only a container that started after this time. Pass the time just
   * before a start or restart call: for a while afterwards the pod reports
   * RUNNING together with the runtime of the container it had before. Not
   * needed after a create.
   */
  startedAfter?: Date | number;
}

/**
 * - `timeout`: the budget, or a deadline on the caller's signal, ran out; the resource still exists.
 * - `interrupted`: the caller's signal aborted for any reason other than a deadline; the resource still exists.
 * - `not_found`: the resource stopped being readable (deleted, or not visible to this key).
 * - `terminal`: the pod can never become ready (EXITED, TERMINATED or ERROR).
 * - `api`: the API answered a 4xx other than 404, 408 or 429, which a retry would not change; see `status`.
 */
export type WaitErrorKind = "timeout" | "interrupted" | "not_found" | "terminal" | "api";

/**
 * Thrown when a wait does not end ready. For `kind` "api", `status` is the HTTP
 * status and `cause` holds the problem details the API returned (`detail`,
 * `errors`, `code`) when it sent a JSON body. The message carries only the
 * status and title, since `detail` and `errors` can echo request content into
 * logs. For "timeout" and "interrupted", `cause` is the abort reason.
 */
export class WaitError extends Error {
  override readonly name = "WaitError";
  /** HTTP status when `kind` is "api". */
  readonly status?: number;

  constructor(
    /** "pod" or "endpoint". */
    readonly resource: "pod" | "endpoint",
    readonly id: string,
    readonly kind: WaitErrorKind,
    /** Last observed state. */
    readonly last: WaitState,
    options: { cause?: unknown; status?: number; message?: string } = {},
  ) {
    const reason = options.message ?? kind.replace("_", " ");
    let message = `wait for ${resource} ${id}: ${reason} (after ${Math.round(last.elapsedMs / 1000)}s)`;
    if (last.detail) message += `; last state: ${last.detail}`;
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.status = options.status;
  }
}

/** A failure that ends the wait at once, raised from inside a poll. */
class Fatal extends Error {
  constructor(
    readonly kind: WaitErrorKind,
    readonly detail: string,
    readonly status?: number,
    readonly cause?: unknown,
  ) {
    super(detail);
  }
}

/** Counts consecutive 404s for one resource. */
class Presence {
  private seen = false;
  private missed = 0;
  private firstMiss = 0;
  constructor(private readonly resource: string, private readonly id: string) {}

  found() { this.seen = true; this.missed = 0; }
  /** A failed read says nothing about whether the resource exists. */
  reset() { this.missed = 0; }

  miss(): { ready: false; detail: string } {
    const now = Date.now();
    if (this.missed === 0) this.firstMiss = now;
    this.missed++;
    const grace = this.seen ? GONE_AFTER_MS : UNKNOWN_AFTER_MS;
    if (this.missed >= MIN_MISSES && now - this.firstMiss >= grace) {
      throw new Fatal(
        "not_found",
        this.seen
          ? `${this.resource} ${this.id} was deleted while waiting`
          : `${this.resource} ${this.id} was not readable for ${Math.round((now - this.firstMiss) / 1000)}s`,
      );
    }
    return { ready: false, detail: `${this.resource} ${this.seen ? "not found in the last read" : "not readable yet"}` };
  }
}

type Poll = { ready: boolean; detail: string };

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function checkOptions(options: WaitOptions): { timeoutMs: number; intervalMs: number } {
  const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_WAIT_INTERVAL_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMER_MS) {
    throw new RangeError(`timeoutMs must be positive and at most ${MAX_TIMER_MS}`);
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0 || intervalMs > MAX_TIMER_MS) {
    throw new RangeError(`intervalMs must be positive and at most ${MAX_TIMER_MS}`);
  }
  return { timeoutMs, intervalMs };
}

async function until(
  resource: "pod" | "endpoint",
  id: string,
  options: WaitOptions,
  poll: (signal: AbortSignal) => Promise<Poll>,
): Promise<void> {
  const { timeoutMs, intervalMs } = checkOptions(options);
  const callerSignal = options.signal;
  const start = Date.now();
  const deadline = start + timeoutMs;
  const elapsed = () => Date.now() - start;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("wait budget exhausted", "TimeoutError")), timeoutMs);
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
  if (callerSignal?.aborted) onCallerAbort();
  const signal = controller.signal;

  const report = (state: WaitState) => options.onProgress?.(state);
  // A done signal is an interruption when the caller cancelled it. A deadline,
  // ours or one on the caller's signal (AbortSignal.timeout), is a timeout.
  const stopped = (last: WaitState) =>
    callerSignal?.aborted && (callerSignal.reason as { name?: unknown } | undefined)?.name !== "TimeoutError"
      ? new WaitError(resource, id, "interrupted", last, { cause: callerSignal.reason })
      : new WaitError(resource, id, "timeout", last, { cause: signal.reason });

  let last: WaitState = { ready: false, detail: "", elapsedMs: 0 };
  try {
    while (true) {
      let state: WaitState;
      try {
        const result = await poll(signal);
        state = { ...result, elapsedMs: elapsed() };
      } catch (error) {
        if (error instanceof Fatal) {
          state = { ready: false, detail: error.detail, elapsedMs: elapsed() };
          report(state);
          throw new WaitError(resource, id, error.kind, state, { status: error.status, cause: error.cause, message: error.kind === "api" ? error.detail : undefined });
        }
        if (signal.aborted) {
          // The read was cut off: it says nothing new, so keep the last known
          // state with the real elapsed time.
          throw stopped({ ...last, elapsedMs: elapsed() });
        }
        state = { ready: false, detail: error instanceof Error ? error.message : String(error), elapsedMs: elapsed() };
      }
      last = state;
      report(state);
      if (state.ready) return;

      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new WaitError(resource, id, "timeout", last);
      try {
        await sleep(Math.min(intervalMs, remaining), signal);
      } catch {
        // Report the time actually waited, not the time of the last poll.
        throw stopped({ ...last, elapsedMs: elapsed() });
      }
    }
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}

/** Any 4xx other than 404, 408 and 429 is the same answer on every retry. */
function isFatalStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 404 && status !== 408 && status !== 429;
}

/**
 * The API answers problem details (title, status, detail, errors). Only the
 * title goes into the message: detail and errors can echo request content, so
 * they stay on `cause`. An HTML page from a proxy, or an empty body, has no
 * title and gives the bare status.
 */
function apiDetail(status: number, error: unknown): string {
  const title = (error as { title?: unknown } | null | undefined)?.title;
  return typeof title === "string" && title ? `API answered ${status} ${title}` : `API answered ${status}`;
}

/** The parsed problem details, when the API sent a JSON body. */
function problemCause(error: unknown): unknown {
  return typeof error === "object" && error !== null ? error : undefined;
}

/**
 * Waits until pod `podId` is usable: status RUNNING and its container up. The
 * container counts as up once the API reports its runtime, which it does only
 * after the image is pulled and the container started.
 *
 * Failures: any 4xx other than 404, 408 and 429 ends the wait at once (`kind`
 * "api"); 404, 408, 429, 5xx and network errors are retried; a pod that keeps
 * answering 404 (10 seconds once seen, 60 if never) ends it with "not_found";
 * EXITED, TERMINATED and ERROR end it with "terminal".
 *
 * @throws WaitError when the pod does not become ready.
 * @throws RangeError for an invalid `startedAfter`, `timeoutMs` or `intervalMs`.
 */
export async function waitForPod(
  client: RunpodClient,
  podId: string,
  options: WaitForPodOptions = {},
): Promise<Pod> {
  const presence = new Presence("pod", podId);
  const startedAfter = options.startedAfter === undefined ? undefined : new Date(options.startedAfter).getTime();
  if (startedAfter !== undefined && !Number.isFinite(startedAfter)) {
    throw new RangeError("startedAfter must be a valid Date or epoch milliseconds");
  }
  let pod: Pod | undefined;

  await until("pod", podId, options, async signal => {
    const { data, error, response } = await client.GET("/v2/pods/{id}", {
      params: { path: { id: podId } },
      signal,
    }).catch((e: unknown) => {
      presence.reset(); // a read that failed says nothing about whether it exists
      throw e;
    });
    if (response.status === 404) return presence.miss();
    presence.reset();
    if (!response.ok) {
      if (isFatalStatus(response.status)) throw new Fatal("api", apiDetail(response.status, error), response.status, problemCause(error));
      return { ready: false, detail: `API answered ${response.status}` };
    }
    if (!data) return { ready: false, detail: "pod read returned no pod" };
    presence.found();
    pod = data;
    return podState(data, startedAfter);
  });
  return pod!;
}

function podState(pod: Pod, startedAfter: number | undefined): Poll {
  switch (pod.status) {
    case "EXITED":
    case "TERMINATED":
    case "ERROR": {
      const status = pod.status.toLowerCase();
      throw new Fatal("terminal", `pod ${pod.id} is ${status}`);
    }
    case "RUNNING":
      break;
    default:
      return { ready: false, detail: `pod ${pod.status.toLowerCase()}` };
  }
  if (!pod.runtime) return { ready: false, detail: "image pulling or container starting" };
  if (startedAfter !== undefined) {
    if (pod.runtime.uptime === undefined) return { ready: false, detail: "container uptime not reported yet" };
    // The uptime is whole seconds, so allow one second of rounding.
    if (pod.runtime.uptime * 1000 > Date.now() - startedAfter + 1000) {
      return { ready: false, detail: "previous container still reported" };
    }
  }
  return { ready: true, detail: "container up" };
}

/**
 * Waits until at least `minWorkers` workers of endpoint `endpointId` are up on
 * the endpoint's current configuration. A worker counts when its status is
 * RUNNING or IDLE, it is not stale and it reports an uptime above zero. With
 * `minWorkers <= 0` it returns as soon as the worker list answers for the
 * endpoint, since no worker starts without a request.
 *
 * After an update that rolls the workers, stale workers do not count, so the
 * wait ends once enough workers run the new configuration.
 *
 * "Up" means the container runs. Whether the handler inside it serves requests
 * is not visible without sending one.
 *
 * Failure handling is the same as {@link waitForPod}, minus "terminal".
 *
 * @throws WaitError when the endpoint does not get enough workers up.
 * @throws RangeError for a non-finite `minWorkers`, or an invalid `timeoutMs` or `intervalMs`.
 */
export async function waitForEndpoint(
  client: RunpodClient,
  endpointId: string,
  minWorkers: number,
  options: WaitOptions = {},
): Promise<ListEndpointWorkersResponse> {
  if (!Number.isFinite(minWorkers)) throw new RangeError("minWorkers must be a finite number");
  const presence = new Presence("endpoint", endpointId);
  let list: ListEndpointWorkersResponse | undefined;

  await until("endpoint", endpointId, options, async signal => {
    const { data, error, response } = await client.GET("/v2/serverless/{id}/workers", {
      params: { path: { id: endpointId } },
      signal,
    }).catch((e: unknown) => {
      presence.reset(); // a read that failed says nothing about whether it exists
      throw e;
    });
    if (response.status === 404) return presence.miss();
    presence.reset();
    if (!response.ok) {
      if (isFatalStatus(response.status)) throw new Fatal("api", apiDetail(response.status, error), response.status, problemCause(error));
      return { ready: false, detail: `API answered ${response.status}` };
    }
    if (!data) return { ready: false, detail: "worker list returned no body" };
    presence.found();
    list = data;
    return workersState(data, minWorkers);
  });
  return list!;
}

function workersState(list: ListEndpointWorkersResponse, minWorkers: number): Poll {
  if (minWorkers <= 0) return { ready: true, detail: "endpoint ready, no minimum workers" };
  let up = 0;
  let stale = 0;
  for (const w of list.workers) {
    if (w.isStale) stale++;
    else if ((w.status === "RUNNING" || w.status === "IDLE") && (w.uptimeSeconds ?? 0) > 0) up++;
  }
  const s = list.summary;
  return {
    ready: up >= minWorkers,
    detail: `${up} of ${minWorkers} workers up (running ${s.running}, idle ${s.idle}, initializing ${s.initializing}, throttled ${s.throttled}, unhealthy ${s.unhealthy}, stale ${stale})`,
  };
}
