import { BrioUIGroup, type BrioUIGroupOptions } from "./BrioUIGroup";
import type { BrioUIBoxStyle } from "./BrioUITheme";
import {
    readSides,
    type BrioUIPart,
    type BrioUIWidget,
    type BrioUIWidgetHost,
} from "./BrioUIWidget";
import { UIBox } from "./UIBox";

/** Options of `BrioUIPanel`. */
export interface BrioUIPanelOptions extends BrioUIGroupOptions {
    /** Its look (defaults to `panel` of the theme). */
    readonly style?: BrioUIBoxStyle;
}

/**
 * A container with a box behind its widgets. The game does not get the presses on it.
 *
 * @example
 * ```ts
 * const menu = new BrioUIPanel({ anchor: "center", width: 240 }, [
 *     new BrioUILabel("Paused"),
 *     new BrioUIButton("Resume", { onClick: () => game.ui.send("resume") }),
 * ]);
 * ```
 */
export class BrioUIPanel extends BrioUIGroup {
    readonly #options: BrioUIPanelOptions;
    #parts: readonly UIBox[] = [];

    /**
     * Creates a panel.
     *
     * @param options Its look, layout, size and place
     * @param children Its first widgets
     */
    constructor(options: BrioUIPanelOptions = {}, children: readonly BrioUIWidget[] = []) {
        super(options, children);
        this.#options = options;
    }

    /** @internal */
    public override get parts(): readonly BrioUIPart[] {
        return this.#parts;
    }

    /** @internal */
    protected override get hasSurface(): boolean {
        return true;
    }

    /** @internal */
    protected override onMount(host: BrioUIWidgetHost): void {
        const { style = host.theme.panel, padding = host.theme.panelPadding } = this.#options;
        readSides(padding, this.padding);
        this.#parts = [new UIBox(host, style)];
    }

    /** @internal */
    protected override onUnmount(): void {
        this.#parts = [];
    }

    /** @internal */
    protected override place(visible: boolean, opacity: number): void {
        const box = this.box;
        this.#parts[0]?.place(box[0], box[1], box[2], box[3], visible, opacity);
    }
}
