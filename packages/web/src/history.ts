import { Doc, type DocSnapshot, type Op, type Shape } from "@collab-canvas/crdt";

/**
 * Most operations a {@link History} records. Once the history holds this many,
 * later operations are not recorded: the slider then covers the first
 * {@link HISTORY_CAP} operations of the session and the live board keeps
 * the rest.
 */
export const HISTORY_CAP = 20_000;

/**
 * Number of recorded operations between two checkpoints. A checkpoint is a
 * snapshot of the board, so rebuilding a position replays at most
 * `CHECKPOINT_INTERVAL - 1` operations.
 */
export const CHECKPOINT_INTERVAL = 500;

/**
 * The operations of one session, in the order they were applied to the board,
 * starting from the snapshot that the server welcomed the client with.
 *
 * A position `k` is the number of recorded operations applied to the base:
 * {@link History.stateAt} rebuilds the board at that position. Positions are
 * stable: recording more operations never changes the board at an existing
 * position. Only operations that changed the document are recorded, so a
 * duplicate is ignored, as it is by {@link Doc.apply}.
 */
export class History {
  readonly #replica: string;
  /** The board at position `0`, then the board at every multiple of {@link CHECKPOINT_INTERVAL}. */
  readonly #checkpoints: DocSnapshot[];
  readonly #ops: Op[] = [];
  /** The board at the newest position, used to take checkpoints. */
  readonly #tip: Doc;

  /**
   * @param replica Replica id used to rebuild boards; see {@link Doc}.
   * @param base The snapshot the session started from.
   * @throws {RangeError} If `replica` is invalid or `base` cannot be loaded.
   */
  constructor(replica: string, base: DocSnapshot) {
    this.#replica = replica;
    this.#checkpoints = [base];
    this.#tip = Doc.fromSnapshot(replica, base);
  }

  /** Number of recorded operations, which is the newest position. */
  get length(): number {
    return this.#ops.length;
  }

  /**
   * Appends an operation that was applied to the board.
   *
   * @returns `false` if the operation was already recorded or the history is
   *   full (see {@link HISTORY_CAP}); the history is unchanged in that case.
   */
  record(op: Op): boolean {
    if (this.#ops.length >= HISTORY_CAP || !this.#tip.apply(op)) {
      return false;
    }
    this.#ops.push(op);
    if (this.#ops.length % CHECKPOINT_INTERVAL === 0) {
      this.#checkpoints.push(this.#tip.snapshot());
    }
    return true;
  }

  /**
   * The visible shapes of the board after the first `k` recorded operations.
   * `stateAt(0)` is the base board and `stateAt(length)` is the newest one.
   *
   * @throws {RangeError} If `k` is not an integer from `0` to {@link History.length}.
   */
  stateAt(k: number): Shape[] {
    if (!Number.isSafeInteger(k) || k < 0 || k > this.#ops.length) {
      throw new RangeError(`position must be an integer from 0 to ${this.#ops.length}`);
    }
    const index = Math.floor(k / CHECKPOINT_INTERVAL);
    const start = this.#checkpoints[index];
    if (start === undefined) {
      throw new RangeError(`no checkpoint for position ${k}`);
    }
    const doc = Doc.fromSnapshot(this.#replica, start);
    for (const op of this.#ops.slice(index * CHECKPOINT_INTERVAL, k)) {
      doc.apply(op);
    }
    return doc.visibleShapes();
  }
}
