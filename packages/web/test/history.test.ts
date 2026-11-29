import {
  Doc,
  type CreateOp,
  type DocSnapshot,
  type MutableFields,
  type Op,
  type Shape,
  type ShapeInit,
} from "@collab-canvas/crdt";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CHECKPOINT_INTERVAL, History, HISTORY_CAP } from "../src/history.js";

const NUM_RUNS = 200;
const MAX_ACTIONS = 60;
const MAX_ARRIVALS = 120;
/** Replica of the viewer whose board the history rebuilds. */
const VIEWER = "viewer";
/** Replicas that author operations in the generated scenarios. */
const AUTHORS = ["alpha", "beta", "gamma"] as const;

/** A welcome snapshot with two shapes, as a server would send it. */
const BASE: DocSnapshot = (() => {
  const server = new Doc("server");
  server.createShape({
    kind: "rect",
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    fill: "#111111",
    stroke: "#222222",
    z: 0,
  });
  server.createShape({
    kind: "ellipse",
    x: 20,
    y: 20,
    w: 5,
    h: 5,
    fill: "#333333",
    stroke: "#444444",
    z: 1,
  });
  return server.snapshot();
})();

const coordArb = fc.integer({ min: -1000, max: 1000 });
const colourArb = fc.stringMatching(/^#[0-9a-f]{6}$/);
const zArb = fc.integer({ min: -3, max: 3 });

const initArb: fc.Arbitrary<ShapeInit> = fc.oneof(
  fc.record({
    kind: fc.constantFrom("rect" as const, "ellipse" as const),
    x: coordArb,
    y: coordArb,
    w: coordArb,
    h: coordArb,
    fill: colourArb,
    stroke: colourArb,
    z: zArb,
  }),
  fc.record({
    kind: fc.constant("stroke" as const),
    points: fc.array(fc.record({ x: coordArb, y: coordArb }), { maxLength: 4 }),
    fill: colourArb,
    stroke: colourArb,
    z: zArb,
  }),
);

const fieldsArb: fc.Arbitrary<Partial<MutableFields>> = fc.oneof(
  fc.record({ x: coordArb, y: coordArb }),
  fc.record({ fill: colourArb }),
  fc.record({ dx: coordArb, dy: coordArb }),
  fc.record({ z: zArb }),
);

/** One authored change. `author` and `target` are reduced modulo their ranges when used. */
type Action =
  | { readonly type: "create"; readonly author: number; readonly init: ShapeInit }
  | {
      readonly type: "update";
      readonly author: number;
      readonly target: number;
      readonly fields: Partial<MutableFields>;
    }
  | { readonly type: "delete"; readonly author: number; readonly target: number };

const actionArb: fc.Arbitrary<Action> = fc.oneof(
  fc.record({ type: fc.constant("create" as const), author: fc.nat(), init: initArb }),
  fc.record({
    type: fc.constant("update" as const),
    author: fc.nat(),
    target: fc.nat(),
    fields: fieldsArb,
  }),
  fc.record({ type: fc.constant("delete" as const), author: fc.nat(), target: fc.nat() }),
);

/**
 * Turns actions into the ops their authors produce. Each author edits its own
 * replica of `base`, so an author may update a shape that another author
 * created. An update or delete is skipped while no shape is known.
 */
function buildOps(actions: readonly Action[], base: DocSnapshot): Op[] {
  const authors = AUTHORS.map((replica) => Doc.fromSnapshot(replica, base));
  const known = Doc.fromSnapshot("probe", base)
    .visibleShapes()
    .map((shape) => shape.id);
  const ops: Op[] = [];
  for (const action of actions) {
    const doc = authors[action.author % AUTHORS.length];
    if (doc === undefined) {
      continue;
    }
    if (action.type === "create") {
      const op = doc.createShape(action.init);
      known.push(op.id);
      ops.push(op);
      continue;
    }
    const id = known[action.target % Math.max(known.length, 1)];
    if (id === undefined) {
      continue;
    }
    ops.push(action.type === "update" ? doc.updateShape(id, action.fields) : doc.deleteShape(id));
  }
  return ops;
}

/** Operations picked from `ops` by arrival indices; repeats model duplicate delivery. */
function arrivals(ops: readonly Op[], picks: readonly number[]): Op[] {
  if (ops.length === 0) {
    return [];
  }
  return picks.map((pick) => ops[pick % ops.length]).filter((op): op is Op => op !== undefined);
}

/** The board after applying `ops` to `base` in order, built from scratch. */
function replay(base: DocSnapshot, ops: readonly Op[]): Shape[] {
  const doc = Doc.fromSnapshot(VIEWER, base);
  for (const op of ops) {
    doc.apply(op);
  }
  return doc.visibleShapes();
}

/** A rectangle create with `x` as its only distinguishing value. */
function rectAt(doc: Doc, x: number, z = 0): CreateOp {
  return doc.createShape({
    kind: "rect",
    x,
    y: 0,
    w: 1,
    h: 1,
    fill: "#111111",
    stroke: "#222222",
    z,
  });
}

describe("History", () => {
  it("property: stateAt(length) equals the live board for any arrival order and duplicates", () => {
    fc.assert(
      fc.property(
        fc.array(actionArb, { maxLength: MAX_ACTIONS }),
        fc.array(fc.nat(), { maxLength: MAX_ARRIVALS }),
        (actions, picks) => {
          const history = new History(VIEWER, BASE);
          const live = Doc.fromSnapshot(VIEWER, BASE);
          for (const op of arrivals(buildOps(actions, BASE), picks)) {
            // Mirrors the connection: only operations that change the board are recorded.
            if (live.apply(op)) {
              expect(history.record(op)).toBe(true);
            }
          }
          expect(history.stateAt(history.length)).toEqual(live.visibleShapes());
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("property: every position is the board after the first k recorded operations", () => {
    fc.assert(
      fc.property(
        fc.array(actionArb, { maxLength: MAX_ACTIONS }),
        fc.array(fc.nat(), { maxLength: MAX_ARRIVALS }),
        (actions, picks) => {
          const history = new History(VIEWER, BASE);
          const recorded = arrivals(buildOps(actions, BASE), picks).filter((op) =>
            history.record(op),
          );
          for (let k = 0; k <= history.length; k++) {
            expect(history.stateAt(k)).toEqual(replay(BASE, recorded.slice(0, k)));
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("property: stateAt(0) is the board of any welcome snapshot", () => {
    fc.assert(
      fc.property(fc.array(actionArb, { maxLength: MAX_ACTIONS }), (actions) => {
        const server = Doc.fromSnapshot("server", BASE);
        for (const op of buildOps(actions, BASE)) {
          server.apply(op);
        }
        const base = server.snapshot();
        const history = new History(VIEWER, base);
        expect(history.stateAt(0)).toEqual(server.visibleShapes());
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("starts empty, and stateAt(0) is the base board", () => {
    const history = new History(VIEWER, BASE);
    expect(history.length).toBe(0);
    expect(history.stateAt(0)).toEqual(replay(BASE, []));
    expect(history.stateAt(0).map((shape) => shape.id)).toEqual(["server:1", "server:2"]);
  });

  it("records an operation once and ignores its duplicate", () => {
    const op = rectAt(new Doc("alpha"), 1);
    const history = new History(VIEWER, BASE);
    expect(history.record(op)).toBe(true);
    expect(history.record(op)).toBe(false);
    expect(history.length).toBe(1);
  });

  it("rebuilds positions on both sides of every checkpoint", () => {
    const author = new Doc("alpha");
    const total = 2 * CHECKPOINT_INTERVAL + 234;
    const ops: Op[] = [];
    for (let i = 0; i < total; i++) {
      const earlier = ops[i - 2];
      if (i % 3 === 2 && earlier?.type === "create") {
        ops.push(author.updateShape(earlier.id, { x: i }));
      } else {
        ops.push(rectAt(author, i, i));
      }
    }
    const history = new History(VIEWER, BASE);
    for (const op of ops) {
      expect(history.record(op)).toBe(true);
    }
    expect(history.length).toBe(total);
    const positions = [
      0,
      1,
      CHECKPOINT_INTERVAL - 1,
      CHECKPOINT_INTERVAL,
      CHECKPOINT_INTERVAL + 1,
      2 * CHECKPOINT_INTERVAL,
      total - 1,
      total,
    ];
    for (const k of positions) {
      expect(history.stateAt(k)).toEqual(replay(BASE, ops.slice(0, k)));
    }
  });

  it("rejects positions that are not integers from 0 to length", () => {
    const history = new History(VIEWER, BASE);
    history.record(rectAt(new Doc("alpha"), 1));
    for (const k of [-1, 2, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => history.stateAt(k)).toThrow(RangeError);
    }
    expect(() => history.stateAt(1)).not.toThrow();
  });

  it("stops recording at the cap, and the positions before it do not change", () => {
    const author = new Doc("alpha");
    const ops: Op[] = [];
    for (let i = 0; i <= HISTORY_CAP; i++) {
      ops.push(rectAt(author, i));
    }
    const history = new History(VIEWER, BASE);
    for (const op of ops.slice(0, HISTORY_CAP)) {
      expect(history.record(op)).toBe(true);
    }
    expect(history.length).toBe(HISTORY_CAP);

    const late = ops[HISTORY_CAP];
    if (late === undefined) {
      throw new Error("the operation past the cap is missing");
    }
    expect(history.record(late)).toBe(false);
    expect(history.length).toBe(HISTORY_CAP);
    expect(() => history.stateAt(HISTORY_CAP + 1)).toThrow(RangeError);

    const shown = history.stateAt(HISTORY_CAP).map((shape) => shape.id);
    expect(shown).not.toContain(late.id);
    expect(shown).toEqual(replay(BASE, ops.slice(0, HISTORY_CAP)).map((shape) => shape.id));
  }, 60_000);
});
