// The three districts as data: what they sell, in which colors, and how they sound.
import { synthWav } from "../shared/procedural-assets.js";

/** A beat of `beats` strokes in `duration` seconds; each rings from `high` down to `low`. */
const strokes = (duration, beats, high, low, wave, volume) => () =>
    synthWav({
        duration,
        wave,
        volume,
        frequency: (t) => {
            const beat = duration / beats;
            const since = t % beat;
            // Silence between the strokes: a pitch of zero holds the wave still
            return since > beat * 0.6 ? 0 : low + (high - low) * Math.exp(-since * 18);
        },
    });
const hum = (duration, pitch, sway, volume) => () =>
    synthWav({
        duration,
        volume,
        frequency: (t) => pitch + sway * Math.sin((t / duration) * Math.PI * 2),
    });

export const STYLES = [
    {
        name: "district_fruit",
        title: "Orchard Row",
        goods: "fruit",
        finish: "glaze",
        colors: ["#e2502f", "#f08a24", "#f4c430", "#9ac53c", "#c43a5a"],
        awnings: ["#efe6cf", "#3f8f6a", "#c9573c", "#d9a03a"],
        lights: ["#ffb866", "#ffd28a", "#ffa04d"],
        paving: ["#6f6a63", "#7b756c", "#625e59", "#857d71"],
        bricks: ["#8d5a43", "#9a6449", "#7e4f3c", "#a36d50"],
        mortar: "#4a3329",
        timber: ["#4d3524", "#6b4a31", "#5c3f2a"],
        crates: ["#a3763f", "#8f6636", "#b58648"],
        sounds: [
            { name: "aud_fruit_cart", wav: strokes(1.6, 4, 240, 90, "sine", 0.35) },
            { name: "aud_fruit_call", wav: hum(2.4, 330, 60, 0.12) },
            { name: "aud_fruit_scale", wav: strokes(2, 3, 1400, 900, "sine", 0.18) },
        ],
    },
    {
        name: "district_glass",
        title: "Blue Glass Court",
        goods: "pot",
        finish: "glaze",
        colors: ["#2f7fd1", "#36b3c9", "#7a5bd6", "#e8eef5", "#2c4fa3"],
        awnings: ["#dfe8f2", "#2d5fa8", "#6a4bb5", "#2f8f9c"],
        lights: ["#8fc4ff", "#a9b6ff", "#7fe3e6"],
        paving: ["#565d6b", "#636b7a", "#4c5260", "#6f7787"],
        bricks: ["#4f5f7c", "#5a6b8a", "#46546f", "#667798"],
        mortar: "#2b3446",
        timber: ["#2f3440", "#454c5c", "#393f4c"],
        crates: ["#6d7586", "#5b6373", "#7f889a"],
        sounds: [
            { name: "aud_glass_chime", wav: strokes(2.2, 5, 2100, 1500, "sine", 0.14) },
            { name: "aud_glass_hum", wav: hum(2, 180, 12, 0.18) },
            { name: "aud_glass_tap", wav: strokes(1.2, 4, 900, 500, "sine", 0.2) },
        ],
    },
    {
        name: "district_copper",
        title: "Copper Yard",
        last: true,
        goods: "pot",
        finish: "metal",
        colors: ["#d98a4e", "#e6b35a", "#c4693a", "#f0cf9a", "#a85a34"],
        awnings: ["#e0c9a6", "#9c3b2a", "#5a4a42", "#c2703a"],
        lights: ["#ff8b4a", "#ff6f3c", "#ffb066"],
        paving: ["#5b524c", "#665b53", "#4f4742", "#70645b"],
        bricks: ["#5f4a42", "#6b534a", "#54413a", "#775d52"],
        mortar: "#332823",
        timber: ["#3a2c25", "#523f34", "#46352c"],
        crates: ["#7d5a3c", "#6c4d33", "#8c6746"],
        sounds: [
            { name: "aud_copper_hammer", wav: strokes(1.4, 3, 1100, 420, "square", 0.16) },
            { name: "aud_copper_bellows", wav: hum(3, 70, 25, 0.4) },
            { name: "aud_copper_file", wav: strokes(1.8, 6, 500, 300, "noise", 0.12) },
        ],
    },
];
