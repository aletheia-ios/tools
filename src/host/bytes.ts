/**
 * Base64 and UTF-8 in plain JavaScript, for the emulator inside an engine that has neither
 * `atob` nor `TextEncoder`, the app's JSContext included.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Each base64 character's six bits, by char code; -1 for anything else. */
const SEXTETS = (() => {
  const table = new Array<number>(128).fill(-1);
  for (let index = 0; index < ALPHABET.length; index += 1)
    table[ALPHABET.charCodeAt(index)] = index;
  return table;
})();

/** Code points the UTF-8 encoding splits at, and the replacement for what cannot be decoded. */
const ONE_BYTE = 0x80;
const TWO_BYTES = 0x800;
const THREE_BYTES = 0x10000;
const REPLACEMENT = 0xfffd;
const SURROGATES = 0xd800;
const LOW_SURROGATES = 0xdc00;
const SURROGATES_END = 0xe000;
const CONTINUATION = 0x80;
const SIX_BITS = 0x3f;
const BYTE = 0xff;

/**
 * Decodes standard base64, padding optional and whitespace ignored.
 *
 * @throws `Error` on a character outside the alphabet.
 */
export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/[\s=]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 6) / 8));
  let bits = 0;
  let buffer = 0;
  let at = 0;
  for (let index = 0; index < clean.length; index += 1) {
    const value = SEXTETS[clean.charCodeAt(index)] ?? -1;
    if (value < 0) throw new Error(`not base64 at ${index}`);
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at] = (buffer >> bits) & BYTE;
      at += 1;
    }
  }
  return out;
}

/** Encodes bytes as padded standard base64. */
export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = bytes[index + 1] ?? 0;
    const c = bytes[index + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    out += ALPHABET[(triple >> 18) & SIX_BITS];
    out += ALPHABET[(triple >> 12) & SIX_BITS];
    out += index + 1 < bytes.length ? ALPHABET[(triple >> 6) & SIX_BITS] : "=";
    out += index + 2 < bytes.length ? ALPHABET[triple & SIX_BITS] : "=";
  }
  return out;
}

/** The code points of `text`, a lone surrogate read as U+FFFD the way an encoder does. */
function* codePoints(text: string): Generator<number> {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < SURROGATES || unit >= SURROGATES_END) {
      yield unit;
      continue;
    }
    const next = text.charCodeAt(index + 1);
    if (unit < LOW_SURROGATES && next >= LOW_SURROGATES && next < SURROGATES_END) {
      yield THREE_BYTES + ((unit - SURROGATES) << 10) + (next - LOW_SURROGATES);
      index += 1;
    } else {
      yield REPLACEMENT;
    }
  }
}

/** How many bytes `text` takes as UTF-8. */
export function utf8Length(text: string): number {
  let length = 0;
  for (const point of codePoints(text)) {
    if (point < ONE_BYTE) length += 1;
    else if (point < TWO_BYTES) length += 2;
    else if (point < THREE_BYTES) length += 3;
    else length += 4;
  }
  return length;
}

/** Encodes `text` as UTF-8. */
export function toUTF8(text: string): Uint8Array {
  const out = new Uint8Array(utf8Length(text));
  let at = 0;
  const put = (byte: number): void => {
    out[at] = byte;
    at += 1;
  };
  for (const point of codePoints(text)) {
    if (point < ONE_BYTE) {
      put(point);
    } else if (point < TWO_BYTES) {
      put(0xc0 | (point >> 6));
      put(CONTINUATION | (point & SIX_BITS));
    } else if (point < THREE_BYTES) {
      put(0xe0 | (point >> 12));
      put(CONTINUATION | ((point >> 6) & SIX_BITS));
      put(CONTINUATION | (point & SIX_BITS));
    } else {
      put(0xf0 | (point >> 18));
      put(CONTINUATION | ((point >> 12) & SIX_BITS));
      put(CONTINUATION | ((point >> 6) & SIX_BITS));
      put(CONTINUATION | (point & SIX_BITS));
    }
  }
  return out;
}

/** What a lead byte starts: how many continuation bytes follow, its payload, and the range the first of them must fall in. */
function lead(
  byte: number,
): { needed: number; point: number; lower: number; upper: number } | null {
  if (byte >= 0xc2 && byte <= 0xdf)
    return { needed: 1, point: byte & 0x1f, lower: 0x80, upper: 0xbf };
  if (byte >= 0xe0 && byte <= 0xef) {
    return {
      needed: 2,
      point: byte & 0x0f,
      lower: byte === 0xe0 ? 0xa0 : 0x80,
      upper: byte === 0xed ? 0x9f : 0xbf,
    };
  }
  if (byte >= 0xf0 && byte <= 0xf4) {
    return {
      needed: 3,
      point: byte & 0x07,
      lower: byte === 0xf0 ? 0x90 : 0x80,
      upper: byte === 0xf4 ? 0x8f : 0xbf,
    };
  }
  return null;
}

/**
 * Decodes UTF-8 the way the WHATWG decoder (and Swift's `String(decoding:as:)`) does: each
 * maximal ill-formed subpart becomes one U+FFFD, and the byte that broke a sequence starts the
 * next one.
 */
export function fromUTF8(bytes: Uint8Array): string {
  const points: number[] = [];
  let index = 0;
  while (index < bytes.length) {
    const byte = bytes[index] ?? 0;
    index += 1;
    if (byte < ONE_BYTE) {
      points.push(byte);
      continue;
    }
    const head = lead(byte);
    if (head === null) {
      points.push(REPLACEMENT);
      continue;
    }
    let { point, lower, upper } = head;
    let taken = 0;
    while (taken < head.needed) {
      const next = bytes[index];
      if (next === undefined || next < lower || next > upper) break;
      point = (point << 6) | (next & SIX_BITS);
      lower = CONTINUATION;
      upper = 0xbf;
      index += 1;
      taken += 1;
    }
    points.push(taken === head.needed ? point : REPLACEMENT);
  }
  let out = "";
  for (let start = 0; start < points.length; start += 4096) {
    out += String.fromCodePoint(...points.slice(start, start + 4096));
  }
  return out;
}
