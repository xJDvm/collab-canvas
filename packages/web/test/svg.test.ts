import type { Shape } from "@collab-canvas/crdt";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { toSvg } from "../src/svg.js";

const HEADER = '<svg xmlns="http://www.w3.org/2000/svg"';
const probe: Shape = {
  id: "probe",
  kind: "rect",
  x: 1,
  y: 2,
  w: 3,
  h: 4,
  fill: "#111111",
  stroke: "#222222",
  z: 0,
};
const OUTLINE = 'stroke-width="2"';

/** Decodes the five entities that `toSvg` produces, in one pass. */
function unescapeXml(text: string): string {
  const entities: Record<string, string> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&apos;": "'",
  };
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (entity) => entities[entity] ?? entity);
}

/** The `data-id` attribute values of every element, decoded. */
function idsIn(svg: string): string[] {
  return [...svg.matchAll(/ data-id="([^"]*)"/g)].map((match) => unescapeXml(match[1] ?? ""));
}

const fixedBoard: readonly Shape[] = [
  // Deliberately out of drawing order: the output must sort them.
  {
    id: "b",
    kind: "rect",
    x: 200,
    y: 100,
    w: -50,
    h: -30,
    fill: "#3b82f6",
    stroke: "#111827",
    z: 2,
  },
  {
    id: "s1",
    kind: "stroke",
    points: [
      { x: 0, y: 0 },
      { x: 5, y: 5 },
      { x: 10, y: 0 },
    ],
    fill: "#10b981",
    stroke: "#10b981",
    z: 3,
  },
  {
    id: "a",
    kind: "rect",
    x: 10,
    y: 20,
    w: 100,
    h: 50,
    fill: "#ef4444",
    stroke: "#111827",
    z: 2,
  },
  {
    id: "e1",
    kind: "ellipse",
    x: 0,
    y: 0,
    w: 40,
    h: 40,
    fill: "#f59e0b",
    stroke: "#111827",
    z: 1,
  },
];

describe("toSvg", () => {
  it("matches the golden output for a fixed board", () => {
    const expected = [
      `${HEADER} viewBox="-8 -8 216 116" width="216" height="116">`,
      `<ellipse data-id="e1" cx="20" cy="20" rx="20" ry="20" fill="#f59e0b" stroke="#111827" ${OUTLINE}/>`,
      `<rect data-id="a" x="10" y="20" width="100" height="50" fill="#ef4444" stroke="#111827" ${OUTLINE}/>`,
      `<rect data-id="b" x="150" y="70" width="50" height="30" fill="#3b82f6" stroke="#111827" ${OUTLINE}/>`,
      `<path data-id="s1" d="M0 0 L5 5 L10 0" fill="none" stroke="#10b981" ${OUTLINE} stroke-linecap="round" stroke-linejoin="round"/>`,
      "</svg>",
      "",
    ].join("\n");
    expect(toSvg(fixedBoard)).toBe(expected);
  });

  it("writes an empty document with the default size", () => {
    expect(toSvg([])).toBe(
      `${HEADER} viewBox="0 0 800 600" width="800" height="600">\n</svg>\n`,
    );
  });

  it("orders shapes by z, then by id, without mutating the input", () => {
    const input = [...fixedBoard];
    const snapshot = JSON.stringify(input);
    expect(idsIn(toSvg(input))).toEqual(["e1", "a", "b", "s1"]);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(input[0]?.id).toBe("b");
  });

  it("paints later z values over earlier ones", () => {
    const low: Shape = { ...probe, id: "low", z: -1 };
    const high: Shape = { ...probe, id: "high", z: 1e6 };
    expect(idsIn(toSvg([high, low]))).toEqual(["low", "high"]);
  });

  it("escapes the XML metacharacters in shape ids", () => {
    const id = `"<>&'`;
    const svg = toSvg([{ ...probe, id }]);
    expect(svg).toContain('data-id="&quot;&lt;&gt;&amp;&apos;"');
    expect(svg).not.toContain("<>");
    expect(svg).not.toContain('"<');
    expect(idsIn(svg)).toEqual([id]);
  });

  it("writes colours that are not lowercase #rrggbb as none", () => {
    const hostile: Shape = {
      ...probe,
      fill: '#ff0000" onload="alert(1)',
      stroke: "#ABCDEF",
    };
    const svg = toSvg([hostile]);
    expect(svg).toContain('fill="none" stroke="none"');
    expect(svg).not.toContain("onload");
  });

  it("writes a stroke in its fill colour and never fills it", () => {
    const svg = toSvg(fixedBoard.filter((shape) => shape.kind === "stroke"));
    expect(svg).toContain('fill="none" stroke="#10b981"');
  });

  it("omits shapes with non-finite geometry or z", () => {
    const broken: Shape[] = [
      { ...probe, id: "nan", x: Number.NaN },
      { ...probe, id: "inf", z: Number.POSITIVE_INFINITY },
      {
        id: "pt",
        kind: "stroke",
        points: [{ x: Number.NEGATIVE_INFINITY, y: 0 }],
        fill: "#111111",
        stroke: "#111111",
        z: 0,
      },
    ];
    expect(toSvg(broken)).toBe(toSvg([]));
  });

  it("applies a stroke's offset to its points and to the viewBox", () => {
    const moved: Shape = {
      id: "m",
      kind: "stroke",
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      fill: "#111111",
      stroke: "#111111",
      z: 0,
      dx: 100,
      dy: -5,
    };
    expect(toSvg([moved])).toBe(
      [
        `${HEADER} viewBox="92 -13 26 16" width="26" height="16">`,
        `<path data-id="m" d="M100 -5 L110 -5" fill="none" stroke="#111111" ${OUTLINE} stroke-linecap="round" stroke-linejoin="round"/>`,
        "</svg>",
        "",
      ].join("\n"),
    );
  });

  it("omits a stroke whose offset is not finite", () => {
    const moved: Shape = {
      id: "m",
      kind: "stroke",
      points: [{ x: 0, y: 0 }],
      fill: "#111111",
      stroke: "#111111",
      z: 0,
      dx: Number.NaN,
    };
    expect(toSvg([moved])).toBe(toSvg([]));
  });

  it("omits strokes without points", () => {
    const empty: Shape = { id: "none", kind: "stroke", points: [], fill: "#111111", stroke: "#111111", z: 0 };
    expect(toSvg([empty])).toBe(toSvg([]));
  });

  it("writes negative zero as 0", () => {
    const svg = toSvg([{ ...probe, x: -0, y: -0 }]);
    expect(svg).toContain('x="0" y="0"');
    expect(svg).not.toContain("-0");
  });

  it("round-trips any shape id and keeps the markup well formed", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 64 }), (id) => {
        const svg = toSvg([{ ...probe, id }]);
        expect(idsIn(svg)).toEqual([id]);
        expect(svg.split("<").length - 1).toBe(3);
        expect((svg.split('"').length - 1) % 2).toBe(0);
      }),
    );
  });
});
