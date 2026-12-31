import { describe, expect, it } from "vitest";
import { BrioSpring, BrioSpring3 } from "../../src/math/BrioSpring";

describe("BrioSpring", () => {
    it("moves the same however the time is cut", () => {
        for (const damping of [0, 0.3, 1, 1.8]) {
            const make = (): BrioSpring => {
                const spring = new BrioSpring({ frequency: 1.7, damping }).reset(2);
                spring.target = 5;
                spring.velocity = -4;
                return spring;
            };
            const whole = make();
            const parts = make();
            whole.update(0.6);
            for (const dt of [0.1, 0.25, 0.01, 0.24]) parts.update(dt);
            expect(parts.value).toBeCloseTo(whole.value, 9);
            expect(parts.velocity).toBeCloseTo(whole.velocity, 8);
            // The equation itself, in very small steps
            let [x, v] = [2, -4];
            const w = 2 * Math.PI * 1.7;
            for (let i = 0; i < 600_000; i++) {
                v += (-2 * damping * w * v - w * w * (x - 5)) * 1e-6;
                x += v * 1e-6;
            }
            expect(whole.value).toBeCloseTo(x, 3);
        }
    });

    it("reaches the target without passing it at damping 1, and stays finite in long steps", () => {
        const spring = new BrioSpring({ frequency: 3 });
        spring.target = 1;
        let last = 0;
        for (let i = 0; i < 100; i++) {
            const value = spring.update(1 / 60);
            expect(value).toBeGreaterThanOrEqual(last);
            expect(value).toBeLessThanOrEqual(1);
            last = value;
        }
        expect(last).toBeCloseTo(1, 6);
        expect(spring.update(1000)).toBeCloseTo(1);
        const heavy = new BrioSpring({ frequency: 5, damping: 40 }).reset(3);
        heavy.target = 0;
        expect(heavy.update(1e6)).toBeCloseTo(0);
        expect(heavy.update(0)).toBeCloseTo(0);
    });

    it("moves points", () => {
        const spring = new BrioSpring3({ frequency: 2, damping: 0.5 }).reset({ x: 1, y: 2 });
        const line = new BrioSpring({ frequency: 2, damping: 0.5 }).reset(2);
        spring.setTarget({ x: 1, y: 6, z: -1 });
        line.target = 6;
        spring.velocity.y = line.velocity = 3;
        const value = spring.update(0.1);
        expect(value).toBe(spring.value);
        expect([value.x, value.y]).toEqual([1, line.update(0.1)]);
        expect(value.z).toBeLessThan(0);
        spring.value.x = 8;
        expect(spring.update(0).x).toBe(8);
    });
});
