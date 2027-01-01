import { advanceFrames, expect, openExample, test } from "./fixtures";

const PAGE = "/examples/3d-scene-document/";

test.describe("3d-scene-document", () => {
    test("matches its golden frame", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await advanceFrames(page, 30);
        await expect(page.locator("#game canvas")).toHaveScreenshot("harbor.png");
    });

    test("an edit changes the running scene, a broken one does not, and the scene writes itself", async ({
        page,
    }) => {
        await openExample(page, PAGE);
        const source = page.locator("#source");
        const text = await source.inputValue();
        const boat = () =>
            page.evaluate(() => {
                const scene = window.__must(window.__game().activeScene, "scene");
                const { position, rotation } = window.__must(
                    scene.objects3D.get("boat"),
                    "boat",
                ).transform;
                return { x: position.x, roll: rotation.z };
            });
        await expect.poll(async () => (await boat()).roll).not.toBe(0);

        await source.fill(text.replace('"x": 2.1,', '"x": 1.25,'));
        await expect(page.locator("#lines li")).toHaveText(["objects.boat"]);
        expect((await boat()).x).toBe(1.25);

        await source.fill(text.replace('"x": 2.1,', '"x": "left",'));
        await expect(page.locator("#lines li")).toHaveText([
            'objects[2].position.x: expected a number, got "left".',
        ]);
        expect((await boat()).x).toBe(1.25);

        await page.locator("#write").click();
        const written: unknown = JSON.parse(await source.inputValue());
        expect(written).toMatchObject({ objects: { 2: { name: "boat", position: { x: 1.25 } } } });

        // A mesh is made again only with a new scene
        await source.fill(text.replace('"radius": 0.55', '"radius": 0.7'));
        await expect(page.locator("#lines li")).toHaveText(["assets.mesh_hull"]);
        await page.locator("#restart").click();
        await expect(page.locator("#status")).toHaveText("Started again.");
        expect((await boat()).x).toBeCloseTo(2.1);
    });
});
