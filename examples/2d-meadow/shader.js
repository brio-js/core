// The shader of everything that grows, in both languages. `<brio/sway>` brings brio_sway(), which bends a sprite with the
// wind and away from what is in `game.interaction`. `uWind` is no parameter of the material: `game.shaderGlobals` has it.
import { BrioShader } from "../../dist/index.js";

export const growing = new BrioShader("shd_growing", {
    domain: "canvas",
    glsl: {
        vertex: `
            #include <brio/sway>
            uniform float uWind;
            void vertex(inout vec2 corner) { corner = brio_sway(corner, uWind); }
        `,
        fragment: `
            uniform float uShade;
            void fragment(inout vec4 color) {
                // Darker at the ground, and a light that travels with the gusts
                float gust = sin(TIME * 1.6 - spriteToWorld(UV).x * 0.02);
                color.rgb *= mix(uShade, 1.0, 1.0 - UV.y) + 0.07 * gust * (1.0 - UV.y);
            }
        `,
    },
    wgsl: {
        vertex: `
            #include <brio/sway>
            struct BrioParameters { uWind: f32 };
            fn vertex(corner: ptr<function, vec2f>) { *corner = brio_sway(*corner, parameters.uWind); }
        `,
        fragment: `
            struct BrioParameters { uShade: f32 };
            fn fragment(color: ptr<function, vec4f>) {
                // Darker at the ground, and a light that travels with the gusts
                let gust = sin(TIME * 1.6 - spriteToWorld(UV).x * 0.02);
                let light = mix(parameters.uShade, 1.0, 1.0 - UV.y) + 0.07 * gust * (1.0 - UV.y);
                *color = vec4f((*color).rgb * light, (*color).a);
            }
        `,
    },
});
