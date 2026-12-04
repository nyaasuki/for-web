/// <reference lib="webworker" />
import { cleanupOutdatedCaches, precacheAndRoute } from "workbox-precaching";

declare let self: ServiceWorkerGlobalScope;

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

cleanupOutdatedCaches();

/**
 * DeepFilterNet's module and model are too large for the precache manifest,
 * so keep them in their own cache once they have been fetched. Their file
 * names carry a content hash, so a cached copy never goes stale; older
 * versions are dropped when a new one is stored.
 */
const DEEPFILTER_CACHE = "stoat-deepfilter";
const DEEPFILTER_ASSETS = [
  /\/df_bg-[\w-]+\.wasm$/,
  /\/DeepFilterNet3_onnx\.tar-[\w-]+\.gz$/,
];

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const kind = DEEPFILTER_ASSETS.findIndex((re) => re.test(url.pathname));
  if (kind === -1) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(DEEPFILTER_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;

      const response = await fetch(request);
      if (response.ok) {
        for (const old of await cache.keys()) {
          if (DEEPFILTER_ASSETS[kind].test(new URL(old.url).pathname)) {
            await cache.delete(old);
          }
        }
        await cache.put(request, response.clone());
      }
      return response;
    })(),
  );
});

// Generate list using mise scripts:locale
// prettier-ignore
const locale_keys = ["af","am","ar-dz","ar-iq","ar-kw","ar-ly","ar-ma","ar-sa","ar-tn","ar","az","be","bg","bi","bm","bn-bd","bn","bo","br","bs","ca","cs","cv","cy","da","de-at","de-ch","de","dv","el","en-au","en-ca","en-gb","en-ie","en-il","en-in","en-nz","en-sg","en-tt","en","eo","es-do","es-mx","es-pr","es-us","es","et","eu","fa","fi","fo","fr-ca","fr-ch","fr","fy","ga","gd","gl","gom-latn","gu","he","hi","hr","ht","hu","hy-am","id","is","it-ch","it","ja","jv","ka","kk","km","kn","ko","ku","ky","lb","lo","lt","lv","me","mi","mk","ml","mn","mr","ms-my","ms","mt","my","nb","ne","nl-be","nl","nn","oc-lnc","pa-in","pl","pt-br","pt","rn","ro","ru","rw","sd","se","si","sk","sl","sq","sr-cyrl","sr","ss","sv-fi","sv","sw","ta","te","tet","tg","th","tk","tl-ph","tlh","tr","tzl","tzm-latn","tzm","ug-cn","uk","ur","uz-latn","uz","vi","x-pseudo","yo","zh-cn","zh-hk","zh-tw","zh"];

precacheAndRoute(
  self.__WB_MANIFEST.filter((entry) => {
    try {
      const url = typeof entry === "string" ? entry : entry.url;
      if (url.includes("-legacy")) return false;

      const fn = url.split("/").pop();
      if (fn) {
        if (fn.endsWith("css") && !isNaN(parseInt(fn.substring(0, 3)))) {
          return false;
        }

        // Don't cache index.html under any circumstances
        if (fn.endsWith(".html")) {
          return false;
        }

        // Don't cache dayjs locales
        for (const key of locale_keys) {
          if (fn.startsWith(`${key}-`)) {
            return false;
          }
        }

        // Don't cache lingui translations
        if (fn.startsWith("messages-")) {
          return false;
        }
      }

      return true;
    } catch {
      return false;
    }
  }),
);
