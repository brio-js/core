import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioBitmapFont } from "../../src/assets/BrioBitmapFont";
import { besideFile, parseBitmapFont } from "../../src/assets/bitmapFontFile";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { BrioBitmapText } from "../../src/objects/BrioBitmapText";
import type { SpriteDraw } from "../../src/rendering/contracts/RenderBackend";
import { Affine2D } from "../../src/rendering/gpu/Affine2D";
import { fake } from "../helpers/fake";

// Bitmap fonts (T-02): characters from a grid or a BMFont description, laid out with alignment and line breaks

const TEXT = `info face="Tiny Font" size=8 padding=0,0,0,0
common lineHeight=10 base=8 scaleW=64 scaleH=64 pages=1
page id=0 file="tiny font.png"
chars count=3
char id=65   x=1   y=2   width=5  height=7  xoffset=0 yoffset=1 xadvance=6 page=0 chnl=15
char id=86   x=8   y=2   width=6  height=7  xoffset=-1 yoffset=1 xadvance=6 page=0 chnl=15
char id=32   x=0   y=0   width=0  height=0  xoffset=0 yoffset=0 xadvance=3 page=0 chnl=15
kernings count=1
kerning first=65 second=86 amount=-2
`;
const XML = `<?xml version="1.0"?><font><info face="Tiny Font" size="8"/><common lineHeight="10" base="8" pages="1"/>
<pages><page id="0" file="tiny font.png"/></pages><chars count="3">
<char id="65" x="1" y="2" width="5" height="7" xoffset="0" yoffset="1" xadvance="6" page="0"/><char id="86" x="8" y="2" width="6" height="7" xoffset="-1" yoffset="1" xadvance="6"/>
<char id="32" x="0" y="0" width="0" height="0" xoffset="0" yoffset="0" xadvance="3"/></chars>
<kernings count="1"><kerning first="65" second="86" amount="-2"/></kernings></font>`;
const char = (id: number, x: number, width: number, xoffset: number, xadvance: number): object => ({
    id,
    x,
    y: width && 2,
    width,
    height: width && 7,
    xoffset,
    yoffset: width && 1,
    xadvance,
});
const JSON_FONT = JSON.stringify({
    common: { lineHeight: 10 },
    pages: ["tiny font.png"],
    chars: [char(65, 1, 5, 0, 6), char(86, 8, 6, -1, 6), char(32, 0, 0, 0, 3)],
    kernings: [{ first: 65, second: 86, amount: -2 }],
});

/** Says that every image has loaded, 40 pixels wide. */
function serveImages(): void {
    vi.spyOn(BrioTexture.prototype, "loadImage").mockResolvedValue();
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(40);
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
}

async function digits(): Promise<BrioBitmapFont> {
    serveImages();
    const font = new BrioBitmapFont("digits", "./digits.png", {
        characters: "ab cde",
        cellWidth: 10,
        cellHeight: 12,
        advances: { " ": 4 },
    });
    await font.load();
    return font;
}

/** Left, top, source left and source top of each character drawn. */
function drawn(text: BrioBitmapText): number[][] {
    const out: number[][] = [];
    text.queue(
        (draw) => {
            out.push([draw.x, draw.y, draw.sx, draw.sy]);
            return true;
        },
        new Affine2D(),
        fake<SpriteDraw>({}),
        { byId: () => undefined },
    );
    return out;
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("BMFont descriptions", () => {
    it("are read as text, XML and JSON", () => {
        const text = parseBitmapFont(TEXT);
        expect(text.lineHeight).toBe(10);
        expect(text.image).toBe("tiny font.png");
        expect(text.glyphs.get(86)).toEqual({
            x: 8,
            y: 2,
            width: 6,
            height: 7,
            offsetX: -1,
            offsetY: 1,
            advance: 6,
        });
        expect(text.glyphs.size).toBe(3);
        expect([...text.kerning.values()]).toEqual([-2]);
        expect(parseBitmapFont(XML)).toEqual(text);
        expect(parseBitmapFont(JSON_FONT)).toEqual(text);
    });

    it("are refused when they are something else or have several images", () => {
        expect(() => parseBitmapFont("BMF\u0003binary")).toThrow(/not a BMFont/);
        expect(() => parseBitmapFont("<html><body>Not found</body></html>")).toThrow(
            /not a BMFont/,
        );
        const two = TEXT.replace("chars count", 'page id=1 file="b.png"\nchars count');
        expect(() => parseBitmapFont(two)).toThrow(/2 images/);
    });

    it("name their image from where they are", () => {
        expect(besideFile("./fonts/a.fnt?v=2/3", "a.png")).toBe("./fonts/a.png");
        expect(besideFile("a.fnt", "a.png")).toBe("a.png");
        expect(besideFile("./fonts/a.fnt", "/img/a.png")).toBe("/img/a.png");
        expect(besideFile("blob:x/y", "data:image/png,x")).toBe("data:image/png,x");
    });

    it("load with their image, and say which font failed", async () => {
        serveImages();
        vi.stubGlobal("fetch", async () => new Response(TEXT));
        const font = new BrioBitmapFont("tiny", "./fonts/tiny.fnt");
        expect([font.isLoaded, font.lineHeight, font.has("A")]).toEqual([false, 0, false]);
        await font.load();
        expect([font.isLoaded, font.lineHeight, font.has("A"), font.has("B")]).toEqual([
            true,
            10,
            true,
            false,
        ]);
        expect(font.texture?.src).toBe("./fonts/tiny font.png");
        // "V" goes 2 px back beside "A", and 1 px more by its offset
        const text = new BrioBitmapText("t", "AV", font);
        expect(drawn(text)).toEqual([
            [0, 1, 1, 2],
            [3, 1, 8, 2],
        ]);
        expect(text.transform.size.x).toBe(10);

        vi.stubGlobal("fetch", async () => new Response("nothing"));
        await expect(new BrioBitmapFont("bad", "./bad.fnt").load()).rejects.toThrow(/'bad'/);
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
        await expect(new BrioBitmapFont("bad", "./bad.fnt").load()).rejects.toThrow(/404/);
    });
});

describe("BrioBitmapText", () => {
    it("places the cells of a grid, at a scale, and measures itself", async () => {
        const font = await digits();
        const text = new BrioBitmapText("t", "be a", font, { scale: 2, letterSpacing: 1 });
        // Four cells fit in a row, and the space is one of them
        expect(drawn(text)).toEqual([
            [0, 0, 10, 0],
            [22, 0, 10, 12],
            [54, 0, 0, 0],
        ]);
        expect([text.transform.size.x, text.transform.size.y]).toEqual([74, 24]);
        text.text = 7;
        expect(text.text).toBe("7");
        expect(drawn(text)).toEqual([]);
        text.text = "";
        expect([text.transform.size.x, text.transform.size.y]).toEqual([0, 0]);
    });

    it("breaks lines at spaces and aligns them", async () => {
        const font = await digits();
        const options = { maxWidth: 36, lineSpacing: 3 };
        const text = new BrioBitmapText("t", "ab cd eeeee\nb", font, options);
        const lines = (): number[][] => drawn(text).map(([x, y]) => [x, y]);
        const long = [0, 10, 20, 30, 40].map((x) => [x, 30]);
        expect(lines()).toEqual([[0, 0], [10, 0], [0, 15], [10, 15], ...long, [0, 45]]);
        expect([text.transform.size.x, text.transform.size.y]).toEqual([36, 57]);

        const right = new BrioBitmapText("r", "ab\nc", font, { align: "right" });
        expect(drawn(right).map(([x]) => x)).toEqual([0, 10, 10]);
        const center = new BrioBitmapText("c", "ab\nc", font, { align: "center" });
        expect(drawn(center).map(([x]) => x)).toEqual([0, 10, 5]);
    });

    it("measures again when its font loads, and is copied and restored", async () => {
        serveImages();
        const font = new BrioBitmapFont("late", "./late.png", {
            characters: "ab",
            cellWidth: 10,
            cellHeight: 12,
        });
        const text = new BrioBitmapText("t", "ab", font);
        expect(drawn(text)).toEqual([]);
        await font.load();
        expect(drawn(text)).toHaveLength(2);
        expect(text.transform.size.x).toBe(20);

        const copy = BrioBitmapText.clone(text, "copy");
        expect(copy).toBeInstanceOf(BrioBitmapText);
        expect((copy as BrioBitmapText).text).toBe("ab");
        const state = text.captureState();
        text.text = "bbb";
        text.restoreState(state);
        expect(text.text).toBe("ab");
        font.dispose();
        expect([font.isLoaded, drawn(text)]).toEqual([false, []]);
    });

    it("shows squares for a font that could not be loaded", async () => {
        const font = new BrioBitmapFont("lost", "./lost.fnt");
        vi.spyOn(BrioTexture.prototype, "usePlaceholder").mockResolvedValue();
        vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(16);
        vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
        await font.usePlaceholder();
        expect(drawn(new BrioBitmapText("t", "x y", font)).map(([x]) => x)).toEqual([0, 18]);
    });
});
