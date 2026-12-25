const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";

const BASE64_REVERSE: Record<string, number> = Object.create(null);
for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
  BASE64_REVERSE[BASE64_ALPHABET.charAt(i)] = i;
}

function getBase64Value(input: string, index: number): number {
  const ch = input.charAt(index);
  const value = BASE64_REVERSE[ch];
  if (value === undefined) {
    throw new Error(`Invalid LZString base64 character at index ${index}`);
  }
  return value;
}

/**
 * Pure ES2020 implementation of pieroxy's LZString.decompressFromBase64,
 * matching keiyoushi.lib.lzstring.LZString.
 */
export function decompressFromBase64(input: string): string {
  if (!input) return "";
  const length = input.length;
  const resetValue = 32;
  const dictionary: string[] = ["0", "1", "2"];
  const result: string[] = [];

  let dataVal = getBase64Value(input, 0);
  let dataPosition = resetValue;
  let dataIndex = 1;

  function readBits(bitCount: number): number {
    let bits = 0;
    const maxPower = 1 << bitCount;
    let power = 1;
    while (power !== maxPower) {
      const resb = dataVal & dataPosition;
      dataPosition >>= 1;
      if (dataPosition === 0) {
        dataPosition = resetValue;
        if (dataIndex >= length) {
          throw new Error("Unexpected end of LZString stream");
        }
        dataVal = getBase64Value(input, dataIndex);
        dataIndex += 1;
      }
      bits |= (resb > 0 ? 1 : 0) * power;
      power <<= 1;
    }
    return bits;
  }

  let enlargeIn = 4;
  let numBits = 3;

  const firstMarker = readBits(2);
  let firstChar: string;
  if (firstMarker === 0) {
    firstChar = String.fromCharCode(readBits(8));
  } else if (firstMarker === 1) {
    firstChar = String.fromCharCode(readBits(16));
  } else if (firstMarker === 2) {
    return "";
  } else {
    throw new Error("Invalid LZString header");
  }

  dictionary.push(firstChar);
  let w = firstChar;
  result.push(firstChar);

  while (true) {
    if (dataIndex > length) {
      throw new Error("LZString stream overflow");
    }

    let cc = readBits(numBits);
    if (cc === 0) {
      dictionary.push(String.fromCharCode(readBits(8)));
      cc = dictionary.length - 1;
      enlargeIn -= 1;
    } else if (cc === 1) {
      dictionary.push(String.fromCharCode(readBits(16)));
      cc = dictionary.length - 1;
      enlargeIn -= 1;
    } else if (cc === 2) {
      return result.join("");
    }

    if (enlargeIn === 0) {
      enlargeIn = 1 << numBits;
      numBits += 1;
    }

    let entry: string;
    if (cc < dictionary.length) {
      entry = dictionary[cc];
    } else if (cc === dictionary.length) {
      entry = w + w.charAt(0);
    } else {
      throw new Error("Invalid LZString dictionary index");
    }

    result.push(entry);
    dictionary.push(w + entry.charAt(0));
    enlargeIn -= 1;
    w = entry;

    if (enlargeIn === 0) {
      enlargeIn = 1 << numBits;
      numBits += 1;
    }
  }
}

/**
 * Pure ES2020 LZString.compressToBase64 (primarily used in tests and fixtures).
 */
export function compressToBase64(input: string): string {
  if (!input) return "";

  const dictionary: Record<string, number> = Object.create(null);
  const dictionaryToCreate: Record<string, boolean> = Object.create(null);
  let enlargeIn = 2;
  let dictSize = 3;
  let numBits = 2;
  const output: string[] = [];
  let dataVal = 0;
  let dataPosition = 0;

  function writeBit(bit: number): void {
    dataVal = (dataVal << 1) | (bit & 1);
    if (dataPosition === 5) {
      dataPosition = 0;
      output.push(BASE64_ALPHABET.charAt(dataVal));
      dataVal = 0;
    } else {
      dataPosition += 1;
    }
  }

  function writeValue(value: number, bits: number): void {
    let v = value;
    for (let i = 0; i < bits; i += 1) {
      writeBit(v & 1);
      v >>= 1;
    }
  }

  function decrementEnlargeIn(): void {
    enlargeIn -= 1;
    if (enlargeIn === 0) {
      enlargeIn = 1 << numBits;
      numBits += 1;
    }
  }

  function emitWord(word: string): void {
    if (dictionaryToCreate[word]) {
      const code = word.charCodeAt(0);
      if (code < 256) {
        writeValue(0, numBits);
        writeValue(code, 8);
      } else {
        writeValue(1, numBits);
        writeValue(code, 16);
      }
      decrementEnlargeIn();
      delete dictionaryToCreate[word];
    } else {
      writeValue(dictionary[word], numBits);
    }
  }

  let w = "";
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charAt(i);
    if (dictionary[c] === undefined) {
      dictionary[c] = dictSize;
      dictSize += 1;
      dictionaryToCreate[c] = true;
    }
    const wc = w + c;
    if (dictionary[wc] !== undefined) {
      w = wc;
    } else {
      emitWord(w);
      decrementEnlargeIn();
      dictionary[wc] = dictSize;
      dictSize += 1;
      w = c;
    }
  }

  if (w !== "") {
    emitWord(w);
    decrementEnlargeIn();
  }

  writeValue(2, numBits);

  while (true) {
    dataVal <<= 1;
    if (dataPosition === 5) {
      output.push(BASE64_ALPHABET.charAt(dataVal));
      break;
    }
    dataPosition += 1;
  }

  const raw = output.join("");
  const mod = raw.length % 4;
  if (mod === 0) return raw;
  if (mod === 1) return `${raw}===`;
  if (mod === 2) return `${raw}==`;
  return `${raw}=`;
}
