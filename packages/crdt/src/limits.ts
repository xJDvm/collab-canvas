/**
 * Largest server text frame either side accepts, in UTF-16 code units (`string.length`).
 * The server never sends a welcome frame above this size, and the client drops any
 * incoming text frame above it. Both packages import it from here so the two sides
 * measure the same unit against the same bound.
 */
export const MAX_SERVER_FRAME_CHARS = 1024 * 1024;
