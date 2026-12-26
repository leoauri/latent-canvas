// Time on the canvas: seconds run along x. World y has no meaning here.
/** World units per second: at zoom 1, a second is this many pixels. */
export const PER_SECOND = 100;
export const timeToX = (t) => t * PER_SECOND;
export const xToTime = (x) => x / PER_SECOND;
