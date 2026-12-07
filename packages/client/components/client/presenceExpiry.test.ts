// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { expireBeforeConnect, watchPresenceExpiry } from "./presenceExpiry";

type Handler = (...args: unknown[]) => void;

function fakeClient(opts: { presence: string; record?: object }) {
  const handlers: Record<string, Handler[]> = {};
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let stored = opts.record ? JSON.stringify(opts.record) : undefined;
  const user = {
    status: { presence: opts.presence },
    edit: vi.fn(async (d: { status: { presence: string } }) => {
      user.status.presence = d.status.presence;
    }),
  };
  const client = {
    user,
    ready: () => true,
    on: (e: string, h: Handler) => (handlers[e] ??= []).push(h),
    off: (e: string, h: Handler) =>
      (handlers[e] = (handlers[e] ?? []).filter((x) => x !== h)),
    emit: (e: string, ...a: unknown[]) =>
      (handlers[e] ?? []).forEach((h) => h(...a)),
    api: {
      post: vi.fn(async (path: string, body: Record<string, unknown>) => {
        calls.push({ method: "POST", path, body });
        if (path === "/sync/settings/fetch")
          return stored ? { "presence-expiry": [1, stored] } : {};
        stored = body["presence-expiry"] as string;
      }),
      get: vi.fn(async () => ({ status: { ...user.status } })),
      patch: vi.fn(
        async (path: string, body: { status: { presence: string } }) => {
          calls.push({ method: "PATCH", path, body });
          user.status.presence = body.status.presence;
        },
      ),
    },
  };
  return { client, calls, user, stored: () => stored };
}

describe("presence expiry", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reverts an expired presence before connecting", async () => {
    const f = fakeClient({
      presence: "Busy",
      record: { until: Date.now() - 1000, presence: "Busy" },
    });
    await expireBeforeConnect(f.client as never);
    expect(f.user.status.presence).toBe("Online");
    expect(f.stored()).toBe("{}");
  });

  it("only clears the record if the presence was changed since", async () => {
    const f = fakeClient({
      presence: "Focus",
      record: { until: Date.now() - 1000, presence: "Busy" },
    });
    await expireBeforeConnect(f.client as never);
    expect(f.user.status.presence).toBe("Focus");
    expect(f.stored()).toBe("{}");
  });

  it("leaves a running duration alone", async () => {
    const f = fakeClient({
      presence: "Idle",
      record: { until: Date.now() + 60_000, presence: "Idle" },
    });
    await expireBeforeConnect(f.client as never);
    expect(f.user.status.presence).toBe("Idle");
    expect(f.calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("reverts on time while connected, following pushed updates", async () => {
    const f = fakeClient({ presence: "Busy" });
    const stop = watchPresenceExpiry(f.client as never);
    f.client.emit("ready");
    await vi.advanceTimersByTimeAsync(10);
    f.client.emit("userSettingsUpdate", "me", {
      "presence-expiry": [
        2,
        JSON.stringify({ until: Date.now() + 3000, presence: "Busy" }),
      ],
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.user.status.presence).toBe("Busy");
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.user.edit).toHaveBeenCalledWith({
      status: { presence: "Online" },
    });
    expect(f.user.status.presence).toBe("Online");
    stop();
  });
});
