import type { BrioCamera3D } from "../cameras/BrioCamera3D";
import type { Vec3 } from "../math/vec3";

/** World-space box or sphere of a sector. */
export type BrioSectorVolume =
    | {
          /** Lowest corner of the box. */
          readonly min: Vec3;
          /** Highest corner of the box. */
          readonly max: Vec3;
      }
    | {
          /** Center of the sphere. */
          readonly center: Vec3;
          /** Radius of the sphere, in world units. */
          readonly radius: number;
      };

/** Options of `BrioSectors.define()`. */
export interface BrioSectorOptions {
    /** Sectors visible from this one, which see it back. They may be defined later. */
    readonly sees?: readonly string[];
    /**
     * Where the sector is, to find the one a camera is in: one volume, or several for a room of another shape. A
     * sector without volumes is only used by cameras that name it in `camera.sector`.
     */
    readonly volume?: BrioSectorVolume | readonly BrioSectorVolume[];
}

/** What `BrioSectors.describe()` tells about a sector. */
export interface BrioSectorDescription {
    /** Boxes and spheres of the sector. */
    readonly volume: readonly BrioSectorVolume[];
    /** Names of the sectors it sees. */
    readonly sees: readonly string[];
}

/** Floats per volume: `0`, min (3), max (3) for a box; `1`, center (3), squared radius for a sphere. */
const VOLUME_STRIDE = 7;

interface Sector {
    readonly name: string;
    volumes: Float64Array;
    /** Sectors seen from this one, itself left out. */
    readonly links: Sector[];
    /** Whether the camera of the pass being drawn sees it. */
    visible: boolean;
}

function isVolumeList(
    volume: BrioSectorVolume | readonly BrioSectorVolume[],
): volume is readonly BrioSectorVolume[] {
    return Array.isArray(volume);
}

/**
 * Rooms and areas of a level, and which of them can be seen from which (package R-10). An object names its sector in
 * `object.sector`; a camera skips the objects of every sector that cannot be seen from its own, before any other
 * test, so a building costs what its visible rooms cost. The game decides the layout: the engine does not look at
 * walls.
 *
 * - The sector of a camera is `camera.sector`, or else the one whose volume holds the camera. Where volumes overlap,
 *   as in a doorway, everything seen from any of them is drawn. A camera outside every sector draws all of them.
 * - Objects without a sector, or in one that was not defined, are always drawn. Parts take the sector of their parent
 *   unless they name their own.
 * - Objects of a hidden sector cast no shadow either. Lights, collisions and queries are not affected.
 *
 * Checkpoints and `restart()` do not carry the sectors: a game that opens doors with `connect()` closes them again.
 *
 * `game.sectors` holds the sectors of the objects added to the game, `scene.sectors` those of a scene.
 *
 * @example
 * ```ts
 * scene.sectors
 *     .define("hall", { volume: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 4, z: 5 } }, sees: ["corridor"] })
 *     .define("corridor", { volume: { min: { x: 5, y: 0, z: -1 }, max: { x: 20, y: 3, z: 1 } } })
 *     .define("vault", { volume: { center: { x: 24, y: 1, z: 0 }, radius: 5 } });
 * statue.sector = "hall";
 * gold.sector = "vault";
 * // When the door of the vault opens
 * scene.sectors.connect("corridor", "vault");
 * ```
 */
export class BrioSectors {
    /** Whether hidden sectors are skipped. Turn it off to compare the image or the cost. */
    public enabled: boolean = true;

    readonly #byName = new Map<string, Sector>();
    readonly #list: Sector[] = [];

    /** Number of sectors, those only named in `sees` or `connect()` included. */
    public get size(): number {
        return this.#list.length;
    }

    /** Names of the sectors, in the order they were first named. */
    public get names(): string[] {
        return this.#list.map((sector) => sector.name);
    }

    /**
     * Volumes of a sector and the sectors it sees now.
     *
     * @param name Name of the sector
     * @returns What `define()` takes to make it again, or `undefined` when it does not exist
     */
    public describe(name: string): BrioSectorDescription | undefined {
        const sector = this.#byName.get(name);
        if (!sector) return undefined;
        const volume: BrioSectorVolume[] = [];
        for (let at = 0; at < sector.volumes.length; at += VOLUME_STRIDE) {
            const [kind, x, y, z, a, b, c] = sector.volumes.subarray(at, at + VOLUME_STRIDE);
            volume.push(
                kind === 1
                    ? { center: { x, y, z }, radius: Math.sqrt(a) }
                    : { min: { x, y, z }, max: { x: a, y: b, z: c } },
            );
        }
        return { volume, sees: sector.links.map((link) => link.name) };
    }

    /**
     * Defines a sector. Defining it again replaces its volumes and adds to what it sees.
     *
     * @param name Name used in `object.sector` and `camera.sector`
     * @param options Volumes and the sectors it sees
     * @returns This object, to chain definitions
     * @throws RangeError When the name is empty or a volume has a negative or `NaN` size (`Infinity` is valid)
     */
    public define(name: string, options: BrioSectorOptions = {}): this {
        const volume = options.volume;
        const volumes = volume ? (isVolumeList(volume) ? volume : [volume]) : [];
        const packed = new Float64Array(volumes.length * VOLUME_STRIDE);
        volumes.forEach((v, i) => {
            if ("radius" in v) {
                packed.set(
                    [1, v.center.x, v.center.y, v.center.z, v.radius * v.radius],
                    i * VOLUME_STRIDE,
                );
            } else {
                const { min, max } = v;
                packed.set([0, min.x, min.y, min.z, max.x, max.y, max.z], i * VOLUME_STRIDE);
            }
            const valid =
                "radius" in v
                    ? v.radius >= 0
                    : v.min.x <= v.max.x && v.min.y <= v.max.y && v.min.z <= v.max.z;
            if (!valid || packed.some(Number.isNaN)) {
                throw new RangeError(`Sector "${name}" has a volume of negative or unknown size`);
            }
        });
        this.#sector(name).volumes = packed;
        for (const other of options.sees ?? []) this.connect(name, other);
        return this;
    }

    /**
     * Lets two sectors see each other, for example when a door opens.
     *
     * @param a Name of a sector
     * @param b Name of the other one
     * @returns This object
     */
    public connect(a: string, b: string): this {
        const from = this.#sector(a);
        const to = this.#sector(b);
        if (from !== to && !from.links.includes(to)) {
            from.links.push(to);
            to.links.push(from);
        }
        return this;
    }

    /**
     * Stops two sectors from seeing each other, for example when a door closes.
     *
     * @param a Name of a sector
     * @param b Name of the other one
     * @returns This object
     */
    public disconnect(a: string, b: string): this {
        const from = this.#byName.get(a);
        const to = this.#byName.get(b);
        if (from && to) BrioSectors.#unlink(from, to);
        return this;
    }

    /**
     * Whether objects in `to` are drawn for a camera in `from`.
     *
     * @param from Sector of the camera
     * @param to Sector of the object
     * @returns `true` as well when either was not defined, since nothing is hidden then
     */
    public canSee(from: string, to: string): boolean {
        const a = this.#byName.get(from);
        const b = this.#byName.get(to);
        return !a || !b || a === b || a.links.includes(b);
    }

    /**
     * The first sector with a volume around a point.
     *
     * @param point World-space point
     * @returns Its name, or `undefined` outside every volume
     */
    public sectorAt(point: Vec3): string | undefined {
        for (const sector of this.#list) {
            if (BrioSectors.#holds(sector, point)) return sector.name;
        }
        return undefined;
    }

    /**
     * Removes a sector; its objects are always drawn from then on.
     *
     * @param name Name of the sector
     * @returns Whether it existed
     */
    public remove(name: string): boolean {
        const sector = this.#byName.get(name);
        if (!sector) return false;
        while (sector.links.length > 0) BrioSectors.#unlink(sector, sector.links[0]);
        this.#byName.delete(name);
        this.#list.splice(this.#list.indexOf(sector), 1);
        return true;
    }

    /** Removes every sector. */
    public clear(): void {
        this.#byName.clear();
        this.#list.length = 0;
    }

    /**
     * Works out which sectors `camera` sees, for `isHidden()`. Allocates nothing: it runs once per 3D pass.
     *
     * @internal
     * @param camera Camera of the pass
     * @returns Whether any sector can be hidden from it
     */
    public beginPass(camera: BrioCamera3D): boolean {
        const list = this.#list;
        if (!this.enabled || list.length === 0) return false;
        for (let i = 0; i < list.length; i++) list[i].visible = false;
        if (camera.sector !== "") {
            const sector = this.#byName.get(camera.sector);
            if (!sector) return false;
            BrioSectors.#show(sector);
            return true;
        }
        const eye = camera.eyePosition;
        let inside = false;
        for (let i = 0; i < list.length; i++) {
            if (!BrioSectors.#holds(list[i], eye)) continue;
            BrioSectors.#show(list[i]);
            inside = true;
        }
        return inside;
    }

    /**
     * Whether the camera of the last `beginPass()` does not see a sector.
     *
     * @internal
     * @param name Name of the sector
     */
    public isHidden(name: string): boolean {
        const sector = this.#byName.get(name);
        return sector !== undefined && !sector.visible;
    }

    #sector(name: string): Sector {
        let sector = this.#byName.get(name);
        if (!sector) {
            if (name === "") throw new RangeError("A sector needs a name");
            sector = { name, volumes: new Float64Array(0), links: [], visible: false };
            this.#byName.set(name, sector);
            this.#list.push(sector);
        }
        return sector;
    }

    static #unlink(a: Sector, b: Sector): void {
        const i = a.links.indexOf(b);
        if (i < 0) return;
        a.links.splice(i, 1);
        b.links.splice(b.links.indexOf(a), 1);
    }

    static #show(sector: Sector): void {
        sector.visible = true;
        for (let i = 0; i < sector.links.length; i++) sector.links[i].visible = true;
    }

    static #holds(sector: Sector, p: Vec3): boolean {
        const v = sector.volumes;
        for (let o = 0; o < v.length; o += VOLUME_STRIDE) {
            if (v[o] === 1) {
                const dx = p.x - v[o + 1];
                const dy = p.y - v[o + 2];
                const dz = p.z - v[o + 3];
                if (dx * dx + dy * dy + dz * dz <= v[o + 4]) return true;
            } else if (
                p.x >= v[o + 1] &&
                p.y >= v[o + 2] &&
                p.z >= v[o + 3] &&
                p.x <= v[o + 4] &&
                p.y <= v[o + 5] &&
                p.z <= v[o + 6]
            ) {
                return true;
            }
        }
        return false;
    }
}
