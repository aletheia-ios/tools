import { describe, expect, it } from "vitest";
import { fromBase64, fromUTF8, toBase64, toUTF8, utf8Length } from "./bytes";

/** Deterministic pseudo-random bytes, so a failure reproduces. */
function noise(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let state = seed;
  for (let index = 0; index < length; index += 1) {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    out[index] = state & 0xff;
  }
  return out;
}

/** Text with every UTF-8 length, an astral pair and lone surrogates. */
const TEXT = "a é € 😀 \ud800 x \udc00 end";

describe("base64", () => {
  it("matches Buffer both ways for every length up to 70", () => {
    for (let length = 0; length <= 70; length += 1) {
      // arrange
      const bytes = noise(length, length + 1);
      const expected = Buffer.from(bytes).toString("base64");

      // act
      const encoded = toBase64(bytes);
      const decoded = fromBase64(expected);

      // assert
      expect(encoded).toBe(expected);
      expect([...decoded]).toEqual([...bytes]);
    }
  });

  it("ignores padding and whitespace, and rejects a character outside the alphabet", () => {
    // act
    const loose = fromBase64(" AP8\nB ");

    // assert
    expect([...loose]).toEqual([0, 255, 1]);
    expect(() => fromBase64("AP-B")).toThrow(/not base64 at 2/);
    expect(() => fromBase64("AP\u00ffB")).toThrow(/not base64/);
  });
});

describe("utf8", () => {
  it("encodes like TextEncoder, lone surrogates as U+FFFD, and measures the same length", () => {
    // act
    const encoded = toUTF8(TEXT);

    // assert
    expect([...encoded]).toEqual([...new TextEncoder().encode(TEXT)]);
    expect(utf8Length(TEXT)).toBe(encoded.length);
  });

  it("decodes like a lenient TextDecoder, malformed sequences as U+FFFD", () => {
    // arrange
    const samples = [
      new TextEncoder().encode(TEXT),
      Uint8Array.from([
        0x80, 0xc0, 0xaf, 0xe0, 0x80, 0x80, 0xed, 0xa0, 0x80, 0xf4, 0x90, 0x80, 0x80,
      ]),
      Uint8Array.from([0xe2, 0x82, 0x41, 0xf0, 0x9f, 0x98, 0xc3]),
      noise(4096, 7),
      new TextEncoder().encode("😀".repeat(5000)),
    ];

    // act and assert
    for (const bytes of samples) expect(fromUTF8(bytes)).toBe(new TextDecoder().decode(bytes));
  });
});
