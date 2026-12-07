import { Client } from "@stoat/lib";

/*
 * Presence durations (nyaasuki fork).
 *
 * The desktop client lets you set Idle / Focus / Busy / Invisible for a fixed
 * time (15 min … 3 days). The expiry lives in the account's synced settings
 * under `presence-expiry` as `{ until, presence }`. The web client does not
 * offer durations yet, but honours them: when the time is up it switches the
 * account back to Online — only if the presence is still the one that was set
 * — and clears the record, so a web-only session behaves like the desktop.
 */

const KEY = "presence-expiry";
const TIMED = ["Idle", "Focus", "Busy", "Invisible"];
const FETCH_RETRY = [2000, 5000, 15000];

type Expiry = { until?: number; presence?: string };

function parse(json: string | undefined): Expiry {
  try {
    const o = JSON.parse(json ?? "{}") as Expiry;
    return typeof o.until === "number" &&
      Number.isFinite(o.until) &&
      o.until > 0 &&
      TIMED.includes(o.presence as string)
      ? { until: o.until, presence: o.presence }
      : {};
  } catch {
    return {};
  }
}

const within = <T>(p: Promise<T>, ms: number) =>
  Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("timeout")), ms),
    ),
  ]);

async function fetchExpiry(client: Client): Promise<Expiry> {
  const r = (await client.api.post("/sync/settings/fetch", {
    keys: [KEY],
  })) as Record<string, [number, string]>;
  return parse(r?.[KEY]?.[1]);
}

async function clearExpiry(client: Client) {
  await client.api.post("/sync/settings/set", {
    timestamp: Date.now(),
    [KEY]: JSON.stringify({}),
  } as never);
}

/**
 * Revert using the server's copy of everything, never a cached one: re-read
 * the record and the current presence, switch back to Online only if the
 * record has run out and the presence is still the one it was set for, and
 * re-read once more right before clearing in case another device has just
 * set a new duration.
 * @returns the record as it now stands on the server
 */
async function expireNow(client: Client): Promise<Expiry> {
  const e = await fetchExpiry(client);
  if (!e.until || Date.now() < e.until) return e;
  const me = (await client.api.get("/users/@me")) as {
    status?: { presence?: string };
  };
  if ((me.status?.presence ?? "Online") === e.presence)
    await client.api.patch("/users/@me", {
      status: { presence: "Online" },
    });
  const again = await fetchExpiry(client);
  if (again.until !== e.until) return again;
  await clearExpiry(client);
  return {};
}

/**
 * Before opening the WebSocket: if the duration ran out while no client was
 * open, switch back to Online first so nobody sees the stale status.
 * Gives up after 4 seconds; `watchPresenceExpiry` catches up once connected.
 */
export async function expireBeforeConnect(client: Client) {
  await within(expireNow(client), 4000);
}

/**
 * Call when the user picks a presence in this client: a manual choice is
 * permanent, so drop any duration set elsewhere.
 */
export function clearPresenceExpiry(client: Client) {
  clearExpiry(client).catch(() => {});
}

/**
 * While connected: revert to Online when the duration is up.
 * Re-reads the record on ready, follows changes pushed from other devices,
 * and re-checks when the tab comes back to the foreground.
 * @returns cleanup function
 */
export function watchPresenceExpiry(client: Client) {
  let record: Expiry = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let pullTimer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let reverting = false;
  let stopped = false;

  async function check() {
    // the local copy only decides *when* to look; the decision itself is
    // made on fresh data from the server (the local one may be stale after
    // sleep or a dropped connection)
    if (!record.until || Date.now() < record.until) return;
    if (!client.ready() || reverting || stopped) return;
    reverting = true;
    clearTimeout(retry);
    try {
      const now = await expireNow(client);
      failures = 0;
      if (!stopped) apply(now);
    } catch {
      // rate limited or offline: try again shortly (focus / ready also retry)
      if (!stopped && failures++ < 5)
        retry = setTimeout(() => void check(), 30_000);
    } finally {
      reverting = false;
    }
  }

  function apply(next: Expiry) {
    record = next;
    clearTimeout(timer);
    if (next.until)
      timer = setTimeout(
        () => void check(),
        Math.min(Math.max(0, next.until - Date.now()) + 500, 2 ** 31 - 1),
      );
    void check();
  }

  // re-read on every (re)connect: updates pushed while offline are lost
  const pull = (tries = 0) => {
    fetchExpiry(client)
      .then((e) => {
        if (!stopped) apply(e);
      })
      .catch(() => {
        // the server sometimes answers 429 right after connecting
        if (!stopped && tries < FETCH_RETRY.length)
          pullTimer = setTimeout(() => pull(tries + 1), FETCH_RETRY[tries]);
      });
  };
  const onReady = () => pull();
  const onSettings = (_id: string, u: Record<string, [number, string]>) => {
    if (u[KEY]) apply(parse(u[KEY][1]));
  };
  const onFocus = () => void check();
  const onVisible = () => {
    if (document.visibilityState === "visible") void check();
  };

  client.on("ready", onReady);
  client.on("userSettingsUpdate", onSettings);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisible);

  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(retry);
    clearTimeout(pullTimer);
    client.off("ready", onReady);
    client.off("userSettingsUpdate", onSettings);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
