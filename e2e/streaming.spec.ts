import { expect, test } from "./fixtures";

interface Stop {
    column: number;
    open: string[];
    memory: { geometries: number; textures: number; bytes: number };
    drawn: number;
}

test("a camera crosses a world of 16 cells with flat memory (C-07)", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/e2e/pages/blank.html");
    const stops = await page.evaluate(async () => {
        const world = (await import("/e2e/pages/streaming.js" as string)) as {
            crossWorld(): Promise<Stop[]>;
        };
        return world.crossWorld();
    });
    expect(stops).toHaveLength(32);
    // At both ends there is one neighbor less
    const inside = stops.filter(({ column }) => column > 0 && column < 15);
    for (const { column, open, drawn } of inside) {
        expect(open).toEqual([-1, 0, 1].map((side) => `cell_${column + side}_0`));
        expect(drawn).toBeGreaterThan(40);
    }
    const first = inside[0].memory;
    expect(first.geometries).toBe(3);
    expect(first.textures).toBeGreaterThanOrEqual(3);
    for (const { memory } of inside) expect(memory).toEqual(first);
});
