import type { Point, Shape } from "@collab-canvas/crdt";
import { strokePoints } from "./geometry.js";

/** Colours must match the format `validateOp` accepts: lowercase `#rrggbb`. */
const COLOUR_PATTERN = /^#[0-9a-f]{6}$/;

/** Stroke width of every exported outline, in user units. */
const OUTLINE_WIDTH = 2;

/** Empty margin around the drawing, in user units. */
const MARGIN = 8;

/** The view box of a board with no drawable shapes. */
const EMPTY_SIZE = { width: 800, height: 600 };

const XML_ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

/** Escapes text for use as element content or inside a quoted attribute value. */
function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => XML_ENTITIES[char] ?? char);
}

/** Returns `colour` if it is a valid `#rrggbb` colour, otherwise `none`. */
function paint(colour: string): string {
  return COLOUR_PATTERN.test(colour) ? colour : "none";
}

function isFinitePoint(p: Point): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

/**
 * Whether a shape can be drawn: finite geometry and z-order, and a stroke with
 * at least one point. Other shapes are left out of the export.
 */
function isDrawable(shape: Shape): boolean {
  if (!Number.isFinite(shape.z)) {
    return false;
  }
  if (shape.kind === "stroke") {
    const points = strokePoints(shape);
    return points.length > 0 && points.every(isFinitePoint);
  }
  return [shape.x, shape.y, shape.w, shape.h].every(Number.isFinite);
}

/** Orders shapes by z, then by id, without mutating the input. */
function inDrawingOrder(shapes: readonly Shape[]): Shape[] {
  return shapes.filter(isDrawable).sort((a, b) => {
    if (a.z !== b.z) {
      return a.z - b.z;
    }
    if (a.id === b.id) {
      return 0;
    }
    return a.id < b.id ? -1 : 1;
  });
}

/** A rectangle or ellipse as a normalised box: its top-left corner, width and height. */
interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function boxOf(shape: Extract<Shape, { readonly kind: "rect" | "ellipse" }>): Box {
  return {
    x: Math.min(shape.x, shape.x + shape.w),
    y: Math.min(shape.y, shape.y + shape.h),
    w: Math.abs(shape.w),
    h: Math.abs(shape.h),
  };
}

/** Serialises a number so that it is valid in an SVG attribute. */
function num(n: number): string {
  return String(n === 0 ? 0 : n);
}

/** Markup for one shape. Fills and strokes are painted in their validated colours. */
function elementOf(shape: Shape): string {
  const id = escapeXml(shape.id);
  if (shape.kind === "stroke") {
    // Strokes are painted in their `fill` colour, as on the canvas.
    const d = strokePoints(shape).map((p, i) => `${i === 0 ? "M" : "L"}${num(p.x)} ${num(p.y)}`).join(" ");
    return `<path data-id="${id}" d="${d}" fill="none" stroke="${paint(shape.fill)}" stroke-width="${OUTLINE_WIDTH}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  const box = boxOf(shape);
  const attributes = `fill="${paint(shape.fill)}" stroke="${paint(shape.stroke)}" stroke-width="${OUTLINE_WIDTH}"`;
  if (shape.kind === "rect") {
    return `<rect data-id="${id}" x="${num(box.x)}" y="${num(box.y)}" width="${num(box.w)}" height="${num(box.h)}" ${attributes}/>`;
  }
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return `<ellipse data-id="${id}" cx="${num(cx)}" cy="${num(cy)}" rx="${num(box.w / 2)}" ry="${num(box.h / 2)}" ${attributes}/>`;
}

/** Every point a shape occupies, as the corners of its box or the vertices of its stroke. */
function extremesOf(shape: Shape): readonly Point[] {
  if (shape.kind === "stroke") {
    return strokePoints(shape);
  }
  const box = boxOf(shape);
  return [
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y + box.h },
  ];
}

/**
 * Returns the `viewBox` of the drawing, padded by {@link MARGIN}, together with
 * its size. An empty drawing gets a fixed default size.
 */
function viewportOf(shapes: readonly Shape[]): { viewBox: string; width: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const shape of shapes) {
    for (const p of extremesOf(shape)) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  if (minX > maxX) {
    return { viewBox: `0 0 ${EMPTY_SIZE.width} ${EMPTY_SIZE.height}`, ...EMPTY_SIZE };
  }
  const x = minX - MARGIN;
  const y = minY - MARGIN;
  const width = maxX - minX + 2 * MARGIN;
  const height = maxY - minY + 2 * MARGIN;
  return { viewBox: `${num(x)} ${num(y)} ${num(width)} ${num(height)}`, width, height };
}

/**
 * Serialises a board as a standalone SVG document.
 *
 * Rectangles and ellipses become `<rect>` and `<ellipse>`, strokes become
 * `<path>`. Shapes are emitted in ascending `z` (ties broken by id), so later
 * shapes paint over earlier ones as on the canvas. Shape ids are escaped, and
 * any colour that is not `#rrggbb` is written as `none`. Shapes with
 * non-finite geometry, and strokes without points, are omitted. The input is not modified.
 *
 * @returns The SVG markup, terminated by a newline.
 */
export function toSvg(shapes: readonly Shape[]): string {
  const drawable = inDrawingOrder(shapes);
  const { viewBox, width, height } = viewportOf(drawable);
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${num(width)}" height="${num(height)}">`;
  return [open, ...drawable.map(elementOf), "</svg>"].join("\n") + "\n";
}
