import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioPalette } from "../../src/assets/BrioPalette";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { fake } from "../helpers/fake";

// Palettes (T-02): colors of an image swapped and moved on a copy of it

/** One pixel of each: red, green, blue, half transparent red, and transparent red. */
const PIXELS = [
    [255, 0, 0, 255],
    [0, 255, 0, 255],
    [0, 0, 255, 255],
    [255, 0, 0, 128],
    [255, 0, 0, 0],
];
let shown: number[] = [];
let readable = true;

function image(): HTMLImageElement {
    const element = new Image();
    Object.defineProperties(element, {
        complete: { value: true },
        naturalWidth: { value: PIXELS.length },
        naturalHeight: { value: 1 },
    });
    return element;
}

/** Red, green and blue of each pixel in one number. */
const colors = (): string[] =>
    [0, 1, 2, 3, 4].map((i) =>
        shown
            .slice(i * 4, i * 4 + 3)
            .map((v) => v.toString(16).padStart(2, "0"))
            .join(""),
    );

beforeEach(() => {
    shown = [];
    readable = true;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        fake({
            drawImage: () => undefined,
            getImageData: () => {
                if (!readable) throw new Error("tainted");
                return { data: Uint8ClampedArray.from(PIXELS.flat()) };
            },
            putImageData: (data: ImageData) => {
                shown = [...data.data];
            },
        }),
    );
});

afterEach(() => vi.restoreAllMocks());

describe("BrioPalette", () => {
    it("leaves an image alone until a color changes, and draws a copy once per change", () => {
        const palette = new BrioPalette(["#f00", "#00ff00"]);
        const element = image();
        expect(palette.pictureOf(element)).toBe(element);
        expect(palette.version).toBe(-1);
        palette.setColor(0, "#102030");
        const copy = palette.pictureOf(element);
        expect(copy).not.toBe(element);
        // The pixel that cannot be seen keeps its color, the half transparent one does not
        expect(colors()).toEqual(["102030", "00ff00", "0000ff", "102030", "ff0000"]);
        const version = palette.version;
        shown = [];
        palette.setColor(0, "#102030");
        expect(palette.pictureOf(element)).toBe(copy);
        expect([shown, palette.version]).toEqual([[], version]);
        palette.setColors(["#000001", "#000002"]);
        expect(palette.version).toBeGreaterThan(version);
        palette.pictureOf(element);
        expect(colors().slice(0, 2)).toEqual(["000001", "000002"]);
        expect(palette.getColor(1)).toBe("#000002");
        palette.reset().pictureOf(element);
        expect(colors().slice(0, 2)).toEqual(["ff0000", "00ff00"]);
    });

    it("moves the colors of a cycle by its rate", () => {
        const palette = new BrioPalette(["#ff0000", "#00ff00", "#0000ff"]).cycle(0, 2, 10);
        const element = image();
        palette.update(0.05);
        expect(palette.version).toBe(-1);
        palette.update(0.05);
        palette.pictureOf(element);
        expect(colors().slice(0, 3)).toEqual(["0000ff", "ff0000", "00ff00"]);
        palette.update(0.1);
        palette.update(0.1);
        palette.pictureOf(element);
        expect(colors().slice(0, 3)).toEqual(["ff0000", "00ff00", "0000ff"]);
        const back = new BrioPalette(["#ff0000", "#00ff00", "#0000ff"]).cycle(0, 2, -10);
        back.update(0.1);
        back.pictureOf(element);
        expect(colors().slice(0, 3)).toEqual(["00ff00", "0000ff", "ff0000"]);
    });

    it("keeps an image that it cannot read or that has none of its colors", () => {
        const report = vi.spyOn(BrioConsole, "report").mockImplementation(() => undefined);
        const other = image();
        expect(new BrioPalette(["#123456"]).setColor(0, "#fff").pictureOf(other)).toBe(other);
        expect(report).not.toHaveBeenCalled();
        readable = false;
        const palette = new BrioPalette(["#ff0000"]).setColor(0, "#fff");
        expect([palette.pictureOf(other), palette.pictureOf(other)]).toEqual([other, other]);
        expect(report).toHaveBeenCalledTimes(1);
    });

    it("refuses colors that it does not have, and is shared by copies", () => {
        const palette = new BrioPalette(["#ff0000", "#00ff00"]);
        expect(() => palette.setColor(2, "#fff")).toThrow(RangeError);
        expect(() => palette.getColor(0.5)).toThrow(RangeError);
        expect(() => palette.cycle(1, 1, 5)).toThrow(RangeError);
        expect(() => new BrioPalette(["reddish"])).toThrow(TypeError);
        expect(() => new BrioPalette(Array.from({ length: 257 }, () => "#fff"))).toThrow(/256/);
        const object = new BrioObject2D("o", "spr");
        object.palette = palette;
        expect(BrioObject2D.clone(object, "p").palette).toBe(palette);
    });
});
