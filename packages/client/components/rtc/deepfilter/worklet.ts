/**
 * AudioWorklet that runs DeepFilterNet3 on a mono 48 kHz input.
 *
 * DeepFilterNet works on frames of `hop_size` samples (480 at 48 kHz) while
 * the audio graph hands us 128-sample render quanta, so input and output go
 * through ring buffers. This adds one DeepFilterNet frame of latency on top
 * of the model's own lookahead.
 */
import "./textDecoderPolyfill";

import {
  df_create,
  df_get_frame_length,
  df_process_frame,
  df_set_atten_lim,
  initSync,
} from "./assets/df.js";
import type { DeepFilterMessage, DeepFilterProcessorOptions } from "./types";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(
  name: string,
  ctor: new (options: never) => AudioWorkletProcessor,
): void;

const RENDER_QUANTUM = 128;

class DeepFilterProcessor extends AudioWorkletProcessor {
  private state = 0;
  private frameLength = 0;
  private bypass = false;

  private inputRing = new Float32Array(0);
  private outputRing = new Float32Array(0);
  private inputWrite = 0;
  private inputRead = 0;
  private outputWrite = 0;
  private outputRead = 0;
  private frame = new Float32Array(0);

  constructor(options: { processorOptions: DeepFilterProcessorOptions }) {
    super();

    this.port.onmessage = (event: MessageEvent<DeepFilterMessage>) =>
      this.onMessage(event.data);

    if (sampleRate !== 48000) {
      this.fail(`DeepFilterNet needs 48 kHz audio, got ${sampleRate} Hz`);
      return;
    }

    try {
      const { wasmModule, modelBytes, attenuationLimit } =
        options.processorOptions;

      initSync(wasmModule);
      this.state = df_create(new Uint8Array(modelBytes), attenuationLimit);
      this.frameLength = df_get_frame_length(this.state);

      // Enough room for a few frames plus a render quantum either way
      const size = this.frameLength * 4 + RENDER_QUANTUM * 2;
      this.inputRing = new Float32Array(size);
      this.outputRing = new Float32Array(size);
      this.frame = new Float32Array(this.frameLength);

      // Prime the output with one frame of silence so we never underrun
      // while waiting for the first full input frame.
      this.outputWrite = this.frameLength;

      this.port.postMessage({ type: "ready", frameLength: this.frameLength });
    } catch (error) {
      this.fail(String(error));
    }
  }

  private fail(reason: string) {
    this.state = 0;
    this.port.postMessage({ type: "error", reason });
  }

  private onMessage(message: DeepFilterMessage) {
    switch (message.type) {
      case "setAttenuationLimit":
        if (this.state) df_set_atten_lim(this.state, message.value);
        break;
      case "setBypass":
        this.bypass = message.value;
        break;
    }
  }

  private available(write: number, read: number) {
    const size = this.inputRing.length;
    return (write - read + size) % size;
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    const output = outputs[0];
    if (!output?.length) return true;

    if (!input) {
      for (const channel of output) channel.fill(0);
      return true;
    }

    if (!this.state || this.bypass) {
      for (const channel of output) channel.set(input);
      return true;
    }

    const size = this.inputRing.length;

    for (let i = 0; i < input.length; i++) {
      this.inputRing[this.inputWrite] = input[i];
      this.inputWrite = (this.inputWrite + 1) % size;
    }

    while (
      this.available(this.inputWrite, this.inputRead) >= this.frameLength
    ) {
      for (let i = 0; i < this.frameLength; i++) {
        this.frame[i] = this.inputRing[this.inputRead];
        this.inputRead = (this.inputRead + 1) % size;
      }

      const processed = df_process_frame(this.state, this.frame);
      for (let i = 0; i < processed.length; i++) {
        this.outputRing[this.outputWrite] = processed[i];
        this.outputWrite = (this.outputWrite + 1) % size;
      }
    }

    const channel0 = output[0];
    if (this.available(this.outputWrite, this.outputRead) >= channel0.length) {
      for (let i = 0; i < channel0.length; i++) {
        channel0[i] = this.outputRing[this.outputRead];
        this.outputRead = (this.outputRead + 1) % size;
      }
    } else {
      channel0.fill(0);
    }

    for (let c = 1; c < output.length; c++) output[c].set(channel0);

    return true;
  }
}

registerProcessor(
  "deepfilter-processor",
  DeepFilterProcessor as unknown as new (
    options: never,
  ) => AudioWorkletProcessor,
);
