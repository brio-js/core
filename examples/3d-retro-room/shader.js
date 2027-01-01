// The surface shader of the room, in both languages. `<brio/retro>` brings the brio_ functions.
// A parameter switches each technique, so nothing is compiled again while the room runs.
import { BrioShader } from "../../dist/index.js";

export const retro = new BrioShader("shd_retro", {
    glsl: {
        vertex: `
            #include <brio/retro>
            uniform vec2 uGrid;    // points across and down the screen; 0 turns snapping off
            varying vec3 vAffine;
            void clip(inout vec4 position) {
                if (uGrid.x > 0.0) position = brio_snap(position, uGrid);
                vAffine = brio_affine(UV, position.w);
            }`,
        fragment: `
            #include <brio/retro>
            uniform float uAffine;
            uniform float uThreePoint;
            varying vec3 vAffine;
            void surface(inout BrioSurface s) {
                vec2 uv = uAffine > 0.5 ? brio_affineUv(vAffine) : s.uv;
                // The textures have the filter "nearest", so a plain read shows square texels
                vec4 texel = uThreePoint > 0.5 ? brio_threePoint(uv) : sampleMapLevel(uv, 0.0);
                s.baseColor = COLOR.rgb * texel.rgb;
            }`,
    },
    wgsl: {
        vertex: `
            #include <brio/retro>
            struct BrioParameters { uGrid: vec2f };
            struct BrioVaryings { affine: vec3f };
            fn clip(position: ptr<function, vec4f>) {
                if (parameters.uGrid.x > 0.0) { *position = brio_snap(*position, parameters.uGrid); }
                varyings.affine = brio_affine(UV, (*position).w);
            }`,
        fragment: `
            #include <brio/retro>
            struct BrioParameters { uAffine: f32, uThreePoint: f32 };
            struct BrioVaryings { affine: vec3f };
            fn surface(s: ptr<function, BrioSurface>) {
                let uv = select((*s).uv, brio_affineUv(varyings.affine), parameters.uAffine > 0.5);
                var texel = sampleMapLevel(uv, 0.0);
                if (parameters.uThreePoint > 0.5) { texel = brio_threePoint(uv); }
                (*s).baseColor = COLOR.rgb * texel.rgb;
            }`,
    },
});
