export interface DeepFilterProcessorOptions {
  wasmModule: WebAssembly.Module;
  modelBytes: ArrayBuffer;
  /**
   * Maximum attenuation in dB. 100 removes noise entirely; lower values
   * keep some of the background, which can sound more natural.
   */
  attenuationLimit: number;
}

export type DeepFilterMessage =
  | { type: "setAttenuationLimit"; value: number }
  | { type: "setBypass"; value: boolean };

export type DeepFilterEvent =
  | { type: "ready"; frameLength: number }
  | { type: "error"; reason: string };
