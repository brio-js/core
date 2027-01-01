/** Radiance picture (`.hdr`) of the RGBE bytes in `pixels`, without compression. */
export function radianceFile(
    width: number,
    height: number,
    pixels: readonly number[],
    header: string = "FORMAT=32-bit_rle_rgbe\n",
    size: string = `-Y ${height} +X ${width}`,
): Uint8Array<ArrayBuffer> {
    const text = new TextEncoder().encode(`#?RADIANCE\n${header}\n${size}\n`);
    const bytes = new Uint8Array(text.length + pixels.length);
    bytes.set(text);
    bytes.set(pixels, text.length);
    return bytes;
}
