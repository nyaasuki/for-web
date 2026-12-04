/**
 * AudioWorkletGlobalScope has no TextDecoder. The wasm-bindgen glue only
 * uses it to read error strings out of the module, so a small UTF-8 decoder
 * is enough. Must be imported before the glue.
 */
if (typeof globalThis.TextDecoder === "undefined") {
  class MiniTextDecoder {
    decode(input?: ArrayBufferView | ArrayBuffer): string {
      if (!input) return "";
      const bytes =
        input instanceof ArrayBuffer
          ? new Uint8Array(input)
          : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);

      let out = "";
      for (let i = 0; i < bytes.length; ) {
        const b = bytes[i++];
        let cp: number;
        if (b < 0x80) {
          cp = b;
        } else if (b < 0xe0) {
          cp = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f);
        } else if (b < 0xf0) {
          cp =
            ((b & 0x0f) << 12) |
            ((bytes[i++] & 0x3f) << 6) |
            (bytes[i++] & 0x3f);
        } else {
          cp =
            ((b & 0x07) << 18) |
            ((bytes[i++] & 0x3f) << 12) |
            ((bytes[i++] & 0x3f) << 6) |
            (bytes[i++] & 0x3f);
        }
        out += String.fromCodePoint(cp);
      }
      return out;
    }
  }

  (globalThis as unknown as { TextDecoder: unknown }).TextDecoder =
    MiniTextDecoder;
}

export {};
