/**
 * Where a finger pushes an on-screen stick.
 *
 * @internal
 * @param dx Distance of the finger from the center of the stick, in radii of the stick
 * @param dy The same, positive down
 * @param deadzone Part of the radius, from the center, that counts as no push
 * @param out Written: the push on both axes in `[-1, 1]`, then the place of the knob in radii
 */
export function stickDeflection(dx: number, dy: number, deadzone: number, out: Float64Array): void {
    const length = Math.sqrt(dx * dx + dy * dy);
    // The knob stays on the stick when the finger leaves it
    const held = length > 1 ? 1 / length : 1;
    const clamped = Math.min(1, length);
    // The dead zone is taken from the length, and the rest is stretched, so a push still reaches 1
    const strength = clamped <= deadzone ? 0 : (clamped - deadzone) / (1 - deadzone);
    const scale = clamped > 0 ? strength / clamped : 0;
    out[2] = dx * held;
    out[3] = dy * held;
    out[0] = out[2] * scale;
    out[1] = out[3] * scale;
}
