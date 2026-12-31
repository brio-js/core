// The shaders of the lab, each written twice: GLSL for WebGL2 and WGSL for WebGPU. The engine never translates one into
// the other. A comment after a parameter gives it a control in the page: "@range(min, max)" or "@color".

export const PRESETS = [
    {
        name: "Hologram",
        parameters: { uBeam: "#4fd8ff", uLines: 14, uGlitch: 0.04 },
        glsl: {
            fragment: `uniform vec3 uBeam;   // @color
uniform float uLines;  // @range(2, 40)

// Bright lines that climb the object, and a rim of light
void surface(inout BrioSurface s) {
    vec3 toCamera = normalize(CAMERA_POSITION - s.worldPosition);
    float rim = pow(1.0 - max(dot(toCamera, s.normal), 0.0), 2.0);
    float wave = 0.5 + 0.5 * sin(s.worldPosition.y * uLines - TIME * 4.0);
    s.baseColor = vec3(0.0);
    s.emissive = uBeam * (0.15 + 0.35 * wave + rim);
}
`,
            vertex: `uniform float uGlitch;  // @range(0, 0.3)

// Slices of the object slide sideways
void vertex(inout vec3 position, inout vec3 normal) {
    float slice = floor(position.y * 6.0);
    position.x += sin(slice * 12.9 + floor(TIME * 8.0)) * uGlitch;
}
`,
        },
        wgsl: {
            fragment: `struct BrioParameters {
    uBeam: vec3f,  // @color
    uLines: f32,    // @range(2, 40)
};

// Bright lines that climb the object, and a rim of light
fn surface(s: ptr<function, BrioSurface>) {
    let toCamera = normalize(CAMERA_POSITION - (*s).worldPosition);
    let rim = pow(1.0 - max(dot(toCamera, (*s).normal), 0.0), 2.0);
    let wave = 0.5 + 0.5 * sin((*s).worldPosition.y * parameters.uLines - TIME * 4.0);
    (*s).baseColor = vec3f(0.0);
    (*s).emissive = parameters.uBeam * (0.15 + 0.35 * wave + rim);
}
`,
            vertex: `struct BrioParameters {
    uGlitch: f32,  // @range(0, 0.3)
};

// Slices of the object slide sideways
fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>) {
    let slice = floor((*position).y * 6.0);
    (*position).x += sin(slice * 12.9 + floor(TIME * 8.0)) * parameters.uGlitch;
}
`,
        },
    },
    {
        name: "Molten rock",
        parameters: { uHeat: "#ff5a1f", uScale: 5, uSwell: 0.08 },
        glsl: {
            fragment: `uniform vec3 uHeat;    // @color
uniform float uScale;  // @range(1, 12)

// Cooled plates with light in the cracks between them
void surface(inout BrioSurface s) {
    vec3 p = s.worldPosition * uScale;
    float plates = sin(p.x + sin(p.y + TIME * 0.4)) * sin(p.y) * sin(p.z + sin(p.x));
    float crack = 1.0 - smoothstep(0.0, 0.18, abs(plates));
    s.baseColor = mix(vec3(0.05, 0.04, 0.04), uHeat, crack);
    s.emissive = uHeat * crack * 1.5;
    s.roughness = 0.9;
}
`,
            vertex: `uniform float uSwell;  // @range(0, 0.3)

// The rock breathes
void vertex(inout vec3 position, inout vec3 normal) {
    position += normal * uSwell * sin(TIME * 1.5 + position.y * 4.0);
}
`,
        },
        wgsl: {
            fragment: `struct BrioParameters {
    uHeat: vec3f,  // @color
    uScale: f32,   // @range(1, 12)
};

// Cooled plates with light in the cracks between them
fn surface(s: ptr<function, BrioSurface>) {
    let p = (*s).worldPosition * parameters.uScale;
    let plates = sin(p.x + sin(p.y + TIME * 0.4)) * sin(p.y) * sin(p.z + sin(p.x));
    let crack = 1.0 - smoothstep(0.0, 0.18, abs(plates));
    (*s).baseColor = mix(vec3f(0.05, 0.04, 0.04), parameters.uHeat, crack);
    (*s).emissive = parameters.uHeat * crack * 1.5;
    (*s).roughness = 0.9;
}
`,
            vertex: `struct BrioParameters {
    uSwell: f32,  // @range(0, 0.3)
};

// The rock breathes
fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>) {
    let wave = sin(TIME * 1.5 + (*position).y * 4.0);
    *position += *normal * parameters.uSwell * wave;
}
`,
        },
    },
];
