import { AudioProcessorOptions, Track, TrackProcessor } from "livekit-client";
import { RNNoiseNode } from "livekit-rnnoise-processor";
import { createEffect, createRoot, on } from "solid-js";

import { CONFIGURATION } from "@revolt/common";
import { NoiseSuppresionState, Voice } from "@revolt/state/stores/Voice";

import { DeepFilterNode } from "./deepfilter";

/**
 * Noise suppression modes that run inside this processor
 */
const PROCESSED_MODES: (NoiseSuppresionState | undefined)[] = [
  "enhanced",
  "deepfilter",
];

export class VoiceProcessor implements TrackProcessor<
  Track.Kind.Audio,
  AudioProcessorOptions
> {
  readonly name = "stoat-voice-processor";
  processedTrack?: MediaStreamTrack;

  private audioContext?: AudioContext;
  private settings: Voice;

  private noiseSuppressionNode?: RNNoiseNode | DeepFilterNode;
  /**
   * Bumped on every rebuild so a slow DeepFilterNet load can tell it is stale
   */
  private generation = 0;
  private sourceNode?: MediaStreamAudioSourceNode;
  private highpassNode?: BiquadFilterNode;
  private compressorNode?: DynamicsCompressorNode;
  private gainNode?: GainNode;
  private destinationNode?: MediaStreamAudioDestinationNode;

  private disposeSolidjsContext: () => void = () => {};

  constructor(voiceSettings: Voice) {
    this.settings = voiceSettings;

    // Create a solid root to track changes to the settings
    createRoot((dispose) => {
      // On input volume setting change, set the gain
      createEffect(() => {
        this.setGain(this.getSettings().inputVolume);
      });

      // On noise suppression setting change, toggle noise suppression
      createEffect(
        on(
          () => this.getSettings().noiseSupression,
          (newNoiseSuppresion, oldNoiseSuppression) => {
            // Only rebuild if we move to or from a mode this processor runs
            if (
              oldNoiseSuppression &&
              oldNoiseSuppression !== newNoiseSuppresion &&
              (PROCESSED_MODES.includes(newNoiseSuppresion) ||
                PROCESSED_MODES.includes(oldNoiseSuppression))
            ) {
              this.rebuild();
            }
          },
        ),
      );

      // This is needed to destroy the solid context on unload
      this.disposeSolidjsContext = dispose;
    });
  }

  private getSettings(): Voice {
    return this.settings;
  }

  private setGain(newGain: number) {
    if (this.gainNode) {
      this.gainNode.gain.value = newGain;
    }
  }

  private rebuild() {
    if (this.audioContext && this.sourceNode) {
      void this.updateNoiseSuppression(this.audioContext);
    }
  }

  async init(opts: AudioProcessorOptions): Promise<void> {
    await RNNoiseNode.loadModule(
      opts.audioContext,
      CONFIGURATION.RNNOISE_WORKLET_CDN_URL,
    );
    return this.build(opts);
  }

  async restart(opts: AudioProcessorOptions): Promise<void> {
    return this.build(opts);
  }

  async destroy(): Promise<void> {
    // Destroy the solid context on processor destruction
    this.disposeSolidjsContext();
    this.audioContext = undefined;
    return this.teardown();
  }

  /**
   * Create the noise suppression node for the current setting
   */
  private async createNoiseSuppressionNode(
    context: AudioContext,
  ): Promise<RNNoiseNode | DeepFilterNode | undefined> {
    switch (this.settings.noiseSupression) {
      case "deepfilter": {
        let node: DeepFilterNode | undefined;
        try {
          node = await DeepFilterNode.create(context);
          await node.ready;
          return node;
        } catch (error) {
          node?.disconnect();
          console.error(
            "DeepFilterNet failed to start, falling back to RNNoise",
            error,
          );
          return new RNNoiseNode(context);
        }
      }
      case "enhanced":
        return new RNNoiseNode(context);
      default:
        return undefined;
    }
  }

  private async updateNoiseSuppression(context: AudioContext) {
    const generation = ++this.generation;
    const noiseSuppressionNode = await this.createNoiseSuppressionNode(context);

    // Settings changed or the processor was torn down while we were loading
    if (generation !== this.generation || !this.sourceNode || !this.gainNode) {
      noiseSuppressionNode?.disconnect();
      return;
    }

    // Swap the chain only now, so audio keeps flowing while a model loads
    this.sourceNode.disconnect();
    this.highpassNode?.disconnect();
    this.noiseSuppressionNode?.disconnect();
    this.compressorNode?.disconnect();
    this.highpassNode = undefined;
    this.noiseSuppressionNode = undefined;
    this.compressorNode = undefined;

    if (noiseSuppressionNode) {
      // Create a new highpass filter
      this.highpassNode = context.createBiquadFilter();
      this.highpassNode.type = "highpass";
      this.highpassNode.frequency.value = 50;
      this.highpassNode.Q.value = Math.SQRT1_2;

      this.noiseSuppressionNode = noiseSuppressionNode;
      this.highpassNode.connect(this.noiseSuppressionNode);

      // Create a new dynamics compressor
      this.compressorNode = context.createDynamicsCompressor();
      this.compressorNode.threshold.value = -3;
      this.compressorNode.knee.value = 0;
      this.compressorNode.ratio.value = 20;
      this.compressorNode.attack.value = 0.003;
      this.compressorNode.release.value = 0.05;
      this.noiseSuppressionNode.connect(this.compressorNode);

      // Connect the compressor to the output gain
      this.compressorNode.connect(this.gainNode);
      // Lastly, connect the source to the highpass node to complete loop
      this.sourceNode.connect(this.highpassNode);
    } else {
      // Bypass noise suppression
      this.sourceNode.connect(this.gainNode);
    }
  }

  private async build(opts: AudioProcessorOptions): Promise<void> {
    await this.teardown();
    // If context was passed, store it for restarts
    // If no context was passed, this was a restart so use the old context
    let context = opts.audioContext;
    if (!context) {
      context = this.audioContext!;
    } else {
      this.audioContext = context;
    }
    if (!context) {
      return;
    }
    this.sourceNode = context.createMediaStreamSource(
      new MediaStream([opts.track]),
    );

    // Create the target gain node for input volume
    this.gainNode = context.createGain();
    this.gainNode.gain.value = this.settings.inputVolume;

    // Create the destination node, connect the gain node and send it off to livekit
    this.destinationNode = context.createMediaStreamDestination();
    this.gainNode.connect(this.destinationNode);
    this.processedTrack = this.destinationNode.stream.getAudioTracks()[0];

    // Pass audio through until noise suppression is ready, as the
    // DeepFilterNet model can take a moment to download the first time
    this.sourceNode.connect(this.gainNode);
    void this.updateNoiseSuppression(context);
  }

  private async teardown() {
    // invalidate any noise suppression still loading
    this.generation++;
    this.sourceNode?.disconnect();
    this.highpassNode?.disconnect();
    this.noiseSuppressionNode?.disconnect();
    this.compressorNode?.disconnect();
    this.gainNode?.disconnect();
    this.destinationNode?.disconnect();
    this.sourceNode = undefined;
    this.highpassNode = undefined;
    this.noiseSuppressionNode = undefined;
    this.compressorNode = undefined;
    this.gainNode = undefined;
    this.destinationNode = undefined;
  }
}
