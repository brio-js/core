/** An image of light around a place: red, green and blue per pixel, linear, in rows from the top. @internal */
export interface LightImage {
    readonly data: Float32Array;
    readonly width: number;
    readonly height: number;
}

/** Most pixels that a file may ask for: 16384 x 8192. */
const MAX_PIXELS = 1 << 27;
const NEWLINE = 10;

/**
 * Whether `bytes` start as a Radiance picture (`.hdr`).
 *
 * @internal
 */
export function isRadianceFile(bytes: Uint8Array): boolean {
    return bytes[0] === 0x23 && bytes[1] === 0x3f;
}

/**
 * Reads a Radiance picture (`.hdr`): a text header, then pixels of three mantissas with one shared exponent, plain or
 * run-length encoded by channel.
 *
 * @internal
 * @param bytes The file
 * @returns Its light
 * @throws {Error} When it is another kind of file, or is cut short
 */
export function readRadianceFile(bytes: Uint8Array): LightImage {
    if (!isRadianceFile(bytes)) throw new Error("not a Radiance (.hdr) file");
    let at = 0;
    const line = (): string => {
        const end = bytes.indexOf(NEWLINE, at);
        if (end < 0) throw new Error("the header has no end");
        const text = String.fromCharCode(...bytes.subarray(at, Math.min(end, at + 256)));
        at = end + 1;
        return text.trim();
    };
    let exposure = 1;
    for (let text = line(); text !== ""; text = line()) {
        const value = /^(FORMAT|EXPOSURE)\s*=\s*(\S+)/.exec(text);
        if (value?.[1] === "FORMAT" && value[2] !== "32-bit_rle_rgbe") {
            throw new Error(`its format is ${value[2]}, and only 32-bit_rle_rgbe is read`);
        }
        // Every program that changed the exposure added a line
        if (value?.[1] === "EXPOSURE" && Number(value[2]) > 0) exposure *= Number(value[2]);
    }
    const size = /^-Y (\d+) \+X (\d+)$/.exec(line());
    if (!size) throw new Error("its rows do not run from the top left");
    const height = Number(size[1]);
    const width = Number(size[2]);
    if (width < 1 || height < 1 || width * height > MAX_PIXELS) {
        throw new Error(`its size is ${width}x${height}`);
    }
    const data = new Float32Array(width * height * 3);
    const row = new Uint8Array(width * 4);
    for (let y = 0; y < height; y++) {
        at = readRow(bytes, at, row, width);
        for (let x = 0, o = y * width * 3; x < width; x++, o += 3) {
            const exponent = row[x + width * 3];
            if (exponent === 0) continue;
            const scale = 2 ** (exponent - 136) / exposure;
            data[o] = row[x] * scale;
            data[o + 1] = row[x + width] * scale;
            data[o + 2] = row[x + width * 2] * scale;
        }
    }
    return { data, width, height };
}

/** Reads one row into `row`, channel after channel, and returns where the next one starts. */
function readRow(bytes: Uint8Array, start: number, row: Uint8Array, width: number): number {
    let at = start;
    const encoded =
        width >= 8 &&
        width < 32768 &&
        bytes[at] === 2 &&
        bytes[at + 1] === 2 &&
        ((bytes[at + 2] << 8) | bytes[at + 3]) === width;
    if (!encoded) {
        if (at + width * 4 > bytes.length) throw new Error("the file is cut short");
        for (let x = 0; x < width; x++, at += 4) {
            for (let c = 0; c < 4; c++) row[x + width * c] = bytes[at + c];
        }
        return at;
    }
    at += 4;
    for (let c = 0; c < 4; c++) {
        let x = width * c;
        const end = x + width;
        while (x < end) {
            if (at + 1 >= bytes.length) throw new Error("the file is cut short");
            const count = bytes[at++];
            const run = count > 128 ? count - 128 : count;
            if (run === 0 || x + run > end) throw new Error("a row is longer than the image");
            if (count > 128) row.fill(bytes[at++], x, x + run);
            else {
                if (at + run > bytes.length) throw new Error("the file is cut short");
                row.set(bytes.subarray(at, at + run), x);
                at += run;
            }
            x += run;
        }
    }
    return at;
}
