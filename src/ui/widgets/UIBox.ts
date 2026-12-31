import { BrioNineSlice } from "../../objects/BrioNineSlice";
import { BrioObject2D } from "../../objects/BrioObject2D";
import { BrioShape2D } from "../../objects/BrioShape2D";
import type { BrioUIBoxStyle } from "./BrioUITheme";
import type { BrioUIPart, BrioUIWidgetHost } from "./BrioUIWidget";

/** The object that draws one style, and the size of its shape. */
interface Look {
    readonly object: BrioObject2D;
    readonly geometry: { type: "rectangle"; width: number; height: number; radius: number };
}

/**
 * The box of a widget. It keeps one object for each style it was drawn with, so a button that changes its look only
 * shows another one.
 *
 * @internal
 */
export class UIBox implements BrioUIPart {
    readonly #host: BrioUIWidgetHost;
    readonly #looks = new Map<BrioUIBoxStyle, Look>();
    #current: BrioObject2D | undefined = undefined;
    #style: BrioUIBoxStyle | undefined;
    readonly #box = new Float64Array(4);
    #visible: boolean = false;
    #opacity: number = 1;
    #depth: number = 0;

    constructor(host: BrioUIWidgetHost, style: BrioUIBoxStyle | undefined) {
        this.#host = host;
        this.#style = style;
    }

    public get depth(): number {
        return this.#depth;
    }
    public set depth(value: number) {
        this.#depth = value;
        if (this.#current) this.#current.transform.depth = value;
    }

    /** Changes the look; nothing is drawn without one. */
    public set style(value: BrioUIBoxStyle | undefined) {
        if (value === this.#style) return;
        this.#style = value;
        this.#update();
    }

    public place(
        x: number,
        y: number,
        width: number,
        height: number,
        visible: boolean,
        opacity: number,
    ): void {
        const box = this.#box;
        box[0] = x;
        box[1] = y;
        box[2] = Math.max(0, width);
        box[3] = Math.max(0, height);
        this.#visible = visible;
        this.#opacity = opacity;
        this.#update();
    }

    public dispose(): void {
        this.#looks.forEach(({ object }) => this.#host.hide(object));
        this.#looks.clear();
        this.#current = undefined;
    }

    #update(): void {
        const style = this.#style;
        const box = this.#box;
        const visible = this.#visible && box[2] > 0 && box[3] > 0;
        let look = style && this.#looks.get(style);
        if (style && !look && visible) {
            look = {
                object: createBox(style),
                geometry: { type: "rectangle", width: -1, height: -1, radius: style.radius ?? 0 },
            };
            this.#looks.set(style, look);
            this.#host.show(look.object);
        }
        const object = look?.object;
        const previous = this.#current;
        if (previous && previous !== object) previous.transform.visibility = false;
        this.#current = object;
        if (!style || !look || !object) return;
        const transform = object.transform;
        transform.visibility = visible;
        if (!visible) return;
        transform.opacity = this.#opacity;
        if (transform.depth !== this.#depth) transform.depth = this.#depth;
        let inset = 0;
        if (object instanceof BrioShape2D) {
            // Outlines are centered on the edge: the shape shrinks by half of one, which keeps it in the box and sharp
            inset = style.stroke === undefined ? 0 : (style.strokeWidth ?? 1) / 2;
            const width = Math.max(0, box[2] - inset * 2);
            const height = Math.max(0, box[3] - inset * 2);
            const geometry = look.geometry;
            if (geometry.width !== width || geometry.height !== height) {
                geometry.width = width;
                geometry.height = height;
                object.geometry = geometry;
            }
        } else {
            transform.size.x = box[2];
            transform.size.y = box[3];
        }
        transform.position.x = box[0] + inset;
        transform.position.y = box[1] + inset;
    }
}

function createBox(style: BrioUIBoxStyle): BrioObject2D {
    const { sprite, insets } = style;
    if (sprite === undefined) return BrioShape2D.rectangle("ui_box", 1, 1, style);
    if (insets === undefined) return new BrioObject2D("ui_box", sprite);
    return new BrioNineSlice("ui_box", sprite, {
        width: 1,
        height: 1,
        insets,
        ...(style.borderScale !== undefined ? { borderScale: style.borderScale } : {}),
    });
}
