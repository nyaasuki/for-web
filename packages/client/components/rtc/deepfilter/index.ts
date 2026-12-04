import modelUrl from "./assets/DeepFilterNet3_onnx.tar.gz?url";
import wasmUrl from "./assets/df_bg.wasm?url";
import ASSETS_VERSION from "./assets/VERSION?raw";
import workletUrl from "./worklet.ts?worker&url";

import type {
  DeepFilterEvent,
  DeepFilterMessage,
  DeepFilterProcessorOptions,
} from "./types";

/**
 * DeepFilterNet3 only runs at this sample rate
 */
export const DEEPFILTER_SAMPLE_RATE = 48000;

/**
 * Default attenuation limit in dB
 */
export const DEFAULT_ATTENUATION_LIMIT = 100;

let assets:
  | Promise<{ wasmModule: WebAssembly.Module; modelBytes: ArrayBuffer }>
  | undefined;

const registeredContexts = new WeakSet<BaseAudioContext>();

async function fetchBytes(url: string) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status}`);
  }
  return response.arrayBuffer();
}

async function compile(url: string) {
  if (WebAssembly.compileStreaming) {
    try {
      return await WebAssembly.compileStreaming(fetch(url));
    } catch {
      // wrong content type, or streaming unsupported: fall through
    }
  }
  return WebAssembly.compile(await fetchBytes(url));
}

/**
 * Files bundled with the desktop app, when they match this build
 */
async function bundledAssetUrls() {
  try {
    const bundled = await window.native?.deepFilterAssets?.();
    if (bundled && bundled.version.trim() === ASSETS_VERSION.trim()) {
      return bundled;
    }
  } catch (error) {
    console.warn("Could not read bundled DeepFilterNet files", error);
  }
  return null;
}

async function loadFrom(urls: { wasmUrl: string; modelUrl: string }) {
  const [wasmModule, modelBytes] = await Promise.all([
    compile(urls.wasmUrl),
    fetchBytes(urls.modelUrl),
  ]);
  return { wasmModule, modelBytes };
}

/**
 * Compile the module and fetch the model once per page, preferring the
 * copies bundled with the desktop app and falling back to the network
 */
function loadAssets() {
  assets ??= (async () => {
    const bundled = await bundledAssetUrls();
    if (bundled) {
      try {
        return await loadFrom(bundled);
      } catch (error) {
        console.warn("Bundled DeepFilterNet files failed to load", error);
      }
    }
    return loadFrom({ wasmUrl, modelUrl });
  })().catch((error) => {
    // allow a retry on the next call
    assets = undefined;
    throw error;
  });

  return assets;
}

let warmed: Promise<void> | undefined;

/**
 * Download the module and model in the background so they are already in
 * the browser (and service worker) cache when the user joins voice.
 *
 * Only warms the cache; nothing is compiled or kept in memory.
 */
export function preloadDeepFilter() {
  warmed ??= (async () => {
    // nothing to download when the desktop app ships the files
    if (await bundledAssetUrls()) return;

    await Promise.all(
      [wasmUrl, modelUrl].map((url) =>
        fetch(url, { priority: "low" } as RequestInit).then((response) => {
          if (!response.ok) throw new Error(`${url}: ${response.status}`);
          return response.arrayBuffer();
        }),
      ),
    );
  })().catch((error) => {
    // allow a retry later
    warmed = undefined;
    throw error;
  });

  return warmed;
}

/**
 * Whether DeepFilterNet can run in the given context
 */
export function isDeepFilterSupported(context: BaseAudioContext) {
  return (
    typeof WebAssembly !== "undefined" &&
    typeof AudioWorkletNode !== "undefined" &&
    context.sampleRate === DEEPFILTER_SAMPLE_RATE
  );
}

/**
 * Audio node running DeepFilterNet3 noise suppression
 */
export class DeepFilterNode extends AudioWorkletNode {
  /**
   * Resolves once the model is running, rejects if it failed to start
   */
  readonly ready: Promise<void>;

  private constructor(
    context: BaseAudioContext,
    processorOptions: DeepFilterProcessorOptions,
  ) {
    super(context, "deepfilter-processor", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
      outputChannelCount: [1],
      processorOptions,
    });

    this.ready = new Promise((resolve, reject) => {
      this.port.onmessage = (event: MessageEvent<DeepFilterEvent>) => {
        if (event.data.type === "ready") resolve();
        else if (event.data.type === "error") {
          reject(new Error(event.data.reason));
        }
      };
    });
  }

  /**
   * Load the worklet and model, then create a node
   */
  static async create(
    context: BaseAudioContext,
    attenuationLimit = DEFAULT_ATTENUATION_LIMIT,
  ) {
    if (!isDeepFilterSupported(context)) {
      throw new Error(
        `DeepFilterNet is not supported here (sample rate ${context.sampleRate} Hz)`,
      );
    }

    const [{ wasmModule, modelBytes }] = await Promise.all([
      loadAssets(),
      registeredContexts.has(context)
        ? Promise.resolve()
        : context.audioWorklet.addModule(workletUrl).then(() => {
            registeredContexts.add(context);
          }),
    ]);

    return new DeepFilterNode(context, {
      wasmModule,
      // each processor takes its own copy of the model
      modelBytes: modelBytes.slice(0),
      attenuationLimit,
    });
  }

  /**
   * Change how much noise is removed, in dB
   */
  setAttenuationLimit(value: number) {
    this.send({ type: "setAttenuationLimit", value });
  }

  /**
   * Pass audio through untouched
   */
  setBypass(value: boolean) {
    this.send({ type: "setBypass", value });
  }

  private send(message: DeepFilterMessage) {
    this.port.postMessage(message);
  }
}
