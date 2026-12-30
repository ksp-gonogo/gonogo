/**
 * A request to the host failed because the connection to it was down or went
 * down before the answer came. It says nothing about what was asked for, so
 * the same request can succeed once the host is back.
 */
export class PeerConnectionLostError extends Error {}
