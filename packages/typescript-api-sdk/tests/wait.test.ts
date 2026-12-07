import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WaitError, createRunpodClient, waitForEndpoint, waitForPod } from "../src/index.js";

type Reply = { status?: number; body?: unknown; html?: string } | Error;

/** Client whose fetch answers from a script; the last reply repeats. */
function scripted(replies: Reply[]) {
  let calls = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const reply = replies[Math.min(calls++, replies.length - 1)]!;
    if (reply instanceof Error) throw reply;
    if (request.signal.aborted) throw request.signal.reason;
    if (reply.html !== undefined) {
      return new Response(reply.html, { status: reply.status ?? 200, headers: { "Content-Type": "text/html" } });
    }
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
      headers: { "Content-Type": reply.status && reply.status >= 400 ? "application/problem+json" : "application/json" },
    });
  };
  const client = createRunpodClient({ apiKey: "test", fetch: fetchImpl, retry: false, timeoutMs: false });
  return { client, calls: () => calls };
}

const pod = (status: string, runtime?: unknown) => ({ status: 200, body: { id: "p1", status, runtime } });
const worker = (over: Record<string, unknown> = {}) => ({
  id: "w", status: "RUNNING", isStale: false, gpuCount: 0, uptimeSeconds: 10, ...over,
});
const workers = (list: unknown[], summary: Record<string, number> = {}) => ({
  status: 200,
  body: {
    workers: list,
    summary: { running: 0, idle: 0, initializing: 0, throttled: 0, unhealthy: 0, ...summary },
    endpointVersion: 1,
  },
});

const opts = { intervalMs: 1000, timeoutMs: 60_000 };

async function failure(promise: Promise<unknown>, advanceMs: number): Promise<WaitError> {
  const settled = promise.then(() => undefined, (e: unknown) => e);
  await vi.advanceTimersByTimeAsync(advanceMs);
  const error = await settled;
  expect(error).toBeInstanceOf(WaitError);
  return error as WaitError;
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:00Z")); });
afterEach(() => { vi.useRealTimers(); });

describe("waitForPod", () => {
  it("is ready once RUNNING with a runtime, and returns the pod", async () => {
    const { client, calls } = scripted([
      pod("PROVISIONING"), pod("RUNNING"), pod("RUNNING", { uptime: 3 }),
    ]);
    const states: string[] = [];
    const done = waitForPod(client, "p1", { ...opts, onProgress: s => states.push(s.detail) });
    await vi.advanceTimersByTimeAsync(5000);
    const result = await done;
    expect(result.id).toBe("p1");
    expect(calls()).toBe(3);
    expect(states).toEqual(["pod provisioning", "image pulling or container starting", "container up"]);
  });

  it("rejects the previous container's runtime when startedAfter is set", async () => {
    const startedAt = Date.now();
    const { client, calls } = scripted([
      pod("RUNNING", { uptime: 72 }), pod("RUNNING", { uptime: 100 }), pod("RUNNING", { uptime: 2 }),
    ]);
    const done = waitForPod(client, "p1", { ...opts, startedAfter: startedAt });
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    expect(calls()).toBe(3);
  });

  it("without startedAfter the stale runtime reads as ready", async () => {
    const { client, calls } = scripted([pod("RUNNING", { uptime: 72 })]);
    await waitForPod(client, "p1", opts);
    expect(calls()).toBe(1);
  });

  it("waits while the uptime is not reported when startedAfter is set", async () => {
    const { client, calls } = scripted([pod("RUNNING", {}), pod("RUNNING", { uptime: 0 })]);
    const done = waitForPod(client, "p1", { ...opts, startedAfter: new Date() });
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(calls()).toBe(2);
  });

  it.each(["EXITED", "TERMINATED", "ERROR"])("ends at once with terminal on %s", async status => {
    const { client, calls } = scripted([pod(status)]);
    const error = await failure(waitForPod(client, "p1", opts), 0);
    expect(error.kind).toBe("terminal");
    expect(calls()).toBe(1);
  });

  it.each([400, 401, 403, 405, 409, 410, 422])("ends at once on %i with the status", async status => {
    const problem = { title: "Forbidden Thing", status, detail: "token lacks pods:read", errors: ["field x is wrong"] };
    const { client, calls } = scripted([{ status, body: problem }]);
    const error = await failure(waitForPod(client, "p1", opts), 0);
    expect(error.kind).toBe("api");
    expect(error.status).toBe(status);
    expect(error.message).toContain(`API answered ${status} Forbidden Thing`);
    // detail and errors can echo request content: they stay out of the message
    expect(error.message).not.toContain("token lacks pods:read");
    expect(error.message).not.toContain("field x is wrong");
    expect(error.cause).toEqual(problem);
    expect(calls()).toBe(1);
  });

  it("an HTML or empty error body gives the bare status and no cause", async () => {
    const html = scripted([{ status: 400, html: "<h1>400 Bad Request</h1>" }]);
    const htmlError = await failure(waitForPod(html.client, "p1", opts), 0);
    expect(htmlError.kind).toBe("api");
    expect(htmlError.message).toContain("API answered 400");
    expect(htmlError.message).not.toContain("<h1>");
    expect(htmlError.cause).toBeUndefined();

    const empty = scripted([{ status: 422, html: "" }]);
    const emptyError = await failure(waitForEndpoint(empty.client, "e1", 1, opts), 0);
    expect(emptyError.status).toBe(422);
    expect(emptyError.cause).toBeUndefined();
  });

  it.each([408, 429, 500, 503])("retries %i", async status => {
    const { client, calls } = scripted([{ status }, pod("RUNNING", { uptime: 1 })]);
    const done = waitForPod(client, "p1", opts);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(calls()).toBe(2);
  });

  it("retries network errors", async () => {
    const { client, calls } = scripted([new TypeError("fetch failed"), pod("RUNNING", { uptime: 1 })]);
    const done = waitForPod(client, "p1", opts);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(calls()).toBe(2);
  });

  it("gives not_found after 10s of 404s once the pod was seen", async () => {
    const { client, calls } = scripted([pod("RUNNING"), { status: 404 }]);
    const error = await failure(waitForPod(client, "p1", opts), 20_000);
    expect(error.kind).toBe("not_found");
    expect(error.message).toContain("deleted while waiting");
    expect(error.last.elapsedMs).toBe(11_000); // first 404 at 1s, 10s of grace
    expect(calls()).toBe(12);
  });

  it("measures the 404 grace in time, not reads", async () => {
    const fast = scripted([pod("RUNNING"), { status: 404 }]);
    const fastError = await failure(waitForPod(fast.client, "p1", { intervalMs: 100, timeoutMs: 120_000 }), 20_000);
    expect(fastError.kind).toBe("not_found");
    expect(fastError.last.elapsedMs).toBeGreaterThanOrEqual(10_100);

    const slow = scripted([{ status: 404 }]);
    const slowError = await failure(waitForPod(slow.client, "p1", { intervalMs: 60_000, timeoutMs: 600_000 }), 120_000);
    expect(slowError.kind).toBe("not_found");
    expect(slow.calls()).toBe(2);
  });

  it("a new id gets 60s of 404s before not_found", async () => {
    const { client } = scripted([{ status: 404 }]);
    const done = failure(waitForPod(client, "p1", { intervalMs: 1000, timeoutMs: 120_000 }), 59_500);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5000);
    const error = await done;
    expect(error.kind).toBe("not_found");
    expect(error.last.elapsedMs).toBe(60_000);
  });

  it.each([
    ["a failed status", { status: 503 }],
    ["a network error", new TypeError("fetch failed")],
  ] as [string, Reply][])("%s breaks a run of 404s", async (_name, breaker) => {
    // 404s spanning more than 10s in total, but never 10s in one run.
    const run = Array.from({ length: 5 }, () => ({ status: 404 }));
    const { client } = scripted([pod("RUNNING"), ...run, breaker, ...run, pod("RUNNING", { uptime: 1 })]);
    const done = waitForPod(client, "p1", { intervalMs: 2000, timeoutMs: 120_000 });
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
  });

  it("times out with the last state and the real elapsed time", async () => {
    const { client } = scripted([pod("RUNNING")]);
    const error = await failure(waitForPod(client, "p1", { intervalMs: 1000, timeoutMs: 5000 }), 10_000);
    expect(error.kind).toBe("timeout");
    expect(error.last.detail).toBe("image pulling or container starting");
    expect(error.last.elapsedMs).toBe(5000);
    expect(error.message).toContain("after 5s");
    expect(error.message).toContain("image pulling or container starting");
  });

  it("keeps the last state when the deadline cuts a read off", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = (input, init) => {
      const request = new Request(input, init);
      if (calls++ === 0) {
        return Promise.resolve(new Response(JSON.stringify({ id: "p1", status: "RUNNING" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }));
      }
      return new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason)));
    };
    const client = createRunpodClient({ apiKey: "test", fetch: fetchImpl, retry: false, timeoutMs: false });
    const error = await failure(waitForPod(client, "p1", { intervalMs: 1000, timeoutMs: 5000 }), 10_000);
    expect(error.kind).toBe("timeout");
    expect(error.last.detail).toBe("image pulling or container starting");
    expect(error.last.elapsedMs).toBe(5000);
  });

  it("is interrupted by the caller's signal, keeping the reason", async () => {
    const { client } = scripted([pod("RUNNING")]);
    const controller = new AbortController();
    const reason = new Error("stop");
    const done = failure(waitForPod(client, "p1", { ...opts, signal: controller.signal }), 2500);
    await vi.advanceTimersByTimeAsync(1500);
    controller.abort(reason);
    const error = await done;
    expect(error.kind).toBe("interrupted");
    expect(error.cause).toBe(reason);
    expect(error.last.elapsedMs).toBeGreaterThanOrEqual(1500);
  });

  it("reports a deadline on the caller's own signal as a timeout", async () => {
    const { client } = scripted([pod("RUNNING")]);
    const controller = new AbortController();
    const done = failure(waitForPod(client, "p1", { ...opts, signal: controller.signal }), 2500);
    await vi.advanceTimersByTimeAsync(1500);
    controller.abort(new DOMException("signal timed out", "TimeoutError"));
    const error = await done;
    expect(error.kind).toBe("timeout");
  });

  it("is interrupted at once when the signal is already aborted", async () => {
    const { client } = scripted([pod("RUNNING", { uptime: 1 })]);
    const controller = new AbortController();
    controller.abort();
    const error = await failure(waitForPod(client, "p1", { ...opts, signal: controller.signal }), 0);
    expect(error.kind).toBe("interrupted");
  });

  it("reports progress for the fatal poll too", async () => {
    const { client } = scripted([pod("EXITED")]);
    const states: { ready: boolean; detail: string }[] = [];
    await failure(waitForPod(client, "p1", { ...opts, onProgress: s => states.push(s) }), 0);
    expect(states).toEqual([{ ready: false, detail: "pod p1 is exited", elapsedMs: 0 }]);
  });

  it("rejects invalid options", async () => {
    const { client } = scripted([pod("RUNNING")]);
    await expect(waitForPod(client, "p1", { timeoutMs: 0 })).rejects.toThrow(RangeError);
    await expect(waitForPod(client, "p1", { intervalMs: -1 })).rejects.toThrow(RangeError);
    await expect(waitForPod(client, "p1", { timeoutMs: 2_147_483_648 })).rejects.toThrow(RangeError);
    await expect(waitForPod(client, "p1", { intervalMs: 2_147_483_648 })).rejects.toThrow(RangeError);
    await expect(waitForPod(client, "p1", { startedAfter: NaN })).rejects.toThrow(RangeError);
    await expect(waitForPod(client, "p1", { startedAfter: new Date("nope") })).rejects.toThrow(RangeError);
    await expect(waitForEndpoint(client, "e1", NaN)).rejects.toThrow(RangeError);
  });
});

describe("waitForEndpoint", () => {
  it("is ready as soon as the list answers when minWorkers is 0", async () => {
    const { client, calls } = scripted([workers([])]);
    const result = await waitForEndpoint(client, "e1", 0, opts);
    expect(result.workers).toEqual([]);
    expect(calls()).toBe(1);
  });

  it("counts RUNNING and IDLE workers with uptime, not stale ones", async () => {
    const { client, calls } = scripted([
      workers([worker({ status: "INITIALIZING", uptimeSeconds: null })]),
      workers([worker({ isStale: true }), worker({ id: "w2", status: "IDLE", uptimeSeconds: 0 })]),
      workers([worker({ isStale: true }), worker({ id: "w2", status: "IDLE", uptimeSeconds: 4 })], { idle: 1 }),
    ]);
    const details: string[] = [];
    const done = waitForEndpoint(client, "e1", 1, { ...opts, onProgress: s => details.push(s.detail) });
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    expect(calls()).toBe(3);
    expect(details[0]).toContain("0 of 1 workers up");
    expect(details[1]).toContain("stale 1");
  });

  it("needs minWorkers workers up", async () => {
    const { client, calls } = scripted([
      workers([worker()]), workers([worker(), worker({ id: "w2" })]),
    ]);
    const done = waitForEndpoint(client, "e1", 2, opts);
    await vi.advanceTimersByTimeAsync(3000);
    await done;
    expect(calls()).toBe(2);
  });

  it("times out when workers never come up", async () => {
    const { client } = scripted([workers([worker({ uptimeSeconds: 0 })], { running: 1 })]);
    const error = await failure(waitForEndpoint(client, "e1", 1, { intervalMs: 1000, timeoutMs: 3000 }), 10_000);
    expect(error.kind).toBe("timeout");
    expect(error.resource).toBe("endpoint");
    expect(error.last.detail).toContain("0 of 1 workers up (running 1");
  });

  it("ends at once on 403 and retries 5xx", async () => {
    const forbidden = scripted([{ status: 403 }]);
    expect((await failure(waitForEndpoint(forbidden.client, "e1", 1, opts), 0)).status).toBe(403);

    const flaky = scripted([{ status: 503 }, workers([])]);
    const done = waitForEndpoint(flaky.client, "e1", 0, opts);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(flaky.calls()).toBe(2);
  });

  it("gives not_found for a deleted endpoint", async () => {
    const { client } = scripted([workers([]), { status: 404 }]);
    const error = await failure(waitForEndpoint(client, "e1", 1, opts), 20_000);
    expect(error.kind).toBe("not_found");
  });

  it("a network error breaks a run of 404s", async () => {
    const run = Array.from({ length: 5 }, () => ({ status: 404 }));
    const { client } = scripted([workers([]), ...run, new TypeError("fetch failed"), ...run, workers([worker()])]);
    const done = waitForEndpoint(client, "e1", 1, { intervalMs: 2000, timeoutMs: 120_000 });
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
  });
});
