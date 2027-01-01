// Where things are: the street is a row of districts of four rooms, and a gatehouse joins each district to the next.

/** A room runs along X. Its openings are at one side or the other in turn, so the way through the street winds. */
export const ROOM = { length: 10, half: 6, height: 4.4 };
export const ROOMS = 4;
export const DISTRICT = ROOM.length * ROOMS;
/** Length of a gatehouse, and the size of its door and of the other openings. */
export const GATE = 1.2;
export const ARCH = { width: 2.4, height: 3 };
export const WALL = 0.3;
/** From the start of one district to the start of the next. */
export const PITCH = DISTRICT + GATE;

/** Z of the opening in wall `w` of a district: wall 0 is its west end and wall 4 its east end. */
export const archZ = (wall) => (wall % 2 ? -2.8 : 2.8);

/** Rooms with a letterbox, and where it stands: in the corner past the way out, so one has to go in. */
export const LETTER_ROOMS = [1, 3];
export const letterboxAt = (district, room) => ({
    x: district * PITCH + (room + 1) * ROOM.length - 1,
    z: archZ(room) * 1.5,
});
