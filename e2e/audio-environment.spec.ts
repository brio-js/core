import { expect, test } from "./fixtures";

// The generated echo of a reverb zone through a real ConvolverNode (S-04), rendered offline: it goes on after the
// sound ends, and dies out in the time that the zone asks for.

test("the generated impulse response echoes and dies out", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const levels = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const rate = 16000;
        const offline = new OfflineAudioContext(1, rate * 1.5, rate);
        // The mixer makes its context on first use; here it gets the offline one
        Object.assign(window, {
            AudioContext: function () {
                return offline;
            },
        });
        const zone = new B.BrioReverbZone({ center: { x: 0, y: 0 }, radius: 1, decay: 1, wet: 1 });
        const click = offline.createBuffer(1, 160, rate);
        click.getChannelData(0).fill(0.5);
        const source = offline.createBufferSource();
        source.buffer = click;
        const input = window.__must(zone.input, "zone.input");
        source.connect(input);
        source.start();
        const heard = (await offline.startRendering()).getChannelData(0);
        const level = (from: number, to: number) => {
            let sum = 0;
            for (let i = from * rate; i < to * rate; i++) sum += heard[i] * heard[i];
            return Math.sqrt(sum / ((to - from) * rate));
        };
        return [level(0.05, 0.25), level(0.45, 0.65), level(0.8, 1), level(1.1, 1.4)];
    });
    expect(levels[0]).toBeGreaterThan(0.001);
    // 60 dB in one second: 24 dB, a factor of 16, in 0.4 s
    expect(levels[1] / levels[0]).toBeGreaterThan(0.02);
    expect(levels[1] / levels[0]).toBeLessThan(0.15);
    expect(levels[2]).toBeLessThan(levels[1]);
    expect(levels[3]).toBeLessThan(1e-5);
});
