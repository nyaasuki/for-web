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
 * Before opening the WebSocket: if the duration ran out while no client was
 * open, switch back to Online first so nobody sees the stale status.
 * Gives up after 4 seconds; `watchPresenceExpiry` catches up once connected.
 */
export async function expireBeforeConnect(client: Client) {
  await within(
    (async () => {
      const e = await fetchExpiry(client);
      if (!e.until || Date.now() < e.until) return;
      const me = (await client.api.get("/users/@me")) as {
        status?: { presence?: string };
      };
      if ((me.status?.presence ?? "Online") === e.presence)
        await client.api.patch("/users/@me", {
          status: { presence: "Online" },
        });
      await clearExpiry(client);
    })(),
    4000,
  );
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
  let reverting = false;

  async function check() {
    const e = record;
    if (!e.until || !e.presence || Date.now() < e.until) return;
    if (!client.user || !client.ready() || reverting) return;
    reverting = true;
    try {
      if ((client.user.status?.presence ?? "Online") === e.presence)
        await client.user.edit({ status: { presence: "Online" } });
      // another device may have set a new duration meanwhile
      if (record.until === e.until) {
        record = {};
        await clearExpiry(client);
      }
    } catch {
      // try again on the next ready / focus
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

  const onReady = () => {
    fetchExpiry(client)
      .then(apply)
      .catch(() => {});
  };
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
    clearTimeout(timer);
    client.off("ready", onReady);
    client.off("userSettingsUpdate", onSettings);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
