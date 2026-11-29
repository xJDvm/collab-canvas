import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

/** A shape as the web client reports it through `window.__ccDebug.shapes()`. */
interface ShapeView {
  readonly id: string;
  readonly kind: string;
}

/** The debug hook as this spec reads it; the web client defines it in development builds. */
interface DebugWindow {
  readonly __ccDebug?: { readonly shapes: () => ShapeView[] };
}

/** Longest wait for the board to reach a state the spec expects. */
const SYNC_TIMEOUT_MS = 10_000;

/** A position in page coordinates, in CSS pixels. */
interface Point {
  readonly x: number;
  readonly y: number;
}

/** Converts a point given relative to the canvas into page coordinates. */
async function onCanvas(page: Page, x: number, y: number): Promise<Point> {
  const box = await page.getByTestId("canvas").boundingBox();
  if (box === null) {
    throw new Error("The canvas is not visible");
  }
  return { x: box.x + x, y: box.y + y };
}

/** Chooses a tool with a pointer click on its toolbar button and checks it is pressed. */
async function chooseTool(
  page: Page,
  testId: "tool-rect" | "tool-ellipse" | "tool-pen",
): Promise<void> {
  const button = page.getByTestId(testId);
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
}

/** Presses at `from`, drags to `to` in several steps and releases. */
async function drag(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

/** Every shape the page currently shows, in the client's own order. */
function shapesOf(page: Page): Promise<ShapeView[]> {
  return page.evaluate(() => (window as unknown as DebugWindow).__ccDebug?.shapes() ?? []);
}

/**
 * Clicks Export SVG and returns the markup of the file the browser downloads.
 * The download listener is registered before the click, so no event is missed.
 */
async function exportSvg(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await page.getByTestId("export-svg").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("whiteboard.svg");
  const path = await file.path();
  return readFile(path, "utf8");
}

/** The SVG elements that stand for shapes; the root `<svg>` element is not counted. */
function figuresIn(svg: string): RegExpMatchArray[] {
  return [...svg.matchAll(/<(rect|ellipse|path)\s[^>]*data-id="([^"]+)"/g)];
}

test("export and time travel show the board as it was at each point", async ({ browser }) => {
  const room = `e2e-${randomBytes(6).toString("hex")}`;
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(`/#room=${room}`);

    await test.step("the board is online", async () => {
      await expect(page.getByTestId("connection-status")).toHaveText("online", {
        timeout: SYNC_TIMEOUT_MS,
      });
    });

    await test.step("draws a rectangle, an ellipse and a pen stroke", async () => {
      await chooseTool(page, "tool-rect");
      await drag(page, await onCanvas(page, 200, 200), await onCanvas(page, 400, 320));
      await chooseTool(page, "tool-ellipse");
      await drag(page, await onCanvas(page, 480, 200), await onCanvas(page, 640, 320));
      await chooseTool(page, "tool-pen");
      await drag(page, await onCanvas(page, 200, 480), await onCanvas(page, 640, 560));
      await expect
        .poll(() => shapesOf(page), { timeout: SYNC_TIMEOUT_MS })
        .toMatchObject([{ kind: "rect" }, { kind: "ellipse" }, { kind: "stroke" }]);
    });

    const [first, ...rest] = await shapesOf(page);
    if (first === undefined) {
      throw new Error("The board has no shapes");
    }

    await test.step("Export SVG downloads all three shapes", async () => {
      const svg = await exportSvg(page);
      expect(svg.startsWith("<svg")).toBe(true);
      const figures = figuresIn(svg);
      expect(figures).toHaveLength(3);
      expect(figures.map((match) => match[2])).toEqual([
        first.id,
        ...rest.map((shape) => shape.id),
      ]);
    });

    await test.step("the slider at position 1 shows only the first shape", async () => {
      await page.getByTestId("history-slider").fill("1");
      await expect(page.getByTestId("history-position")).toHaveText("1 of 3");
      const figures = figuresIn(await exportSvg(page));
      expect(figures).toHaveLength(1);
      expect(figures[0]?.[2]).toBe(first.id);
    });

    await test.step("Live brings back the full board", async () => {
      await page.getByTestId("history-live").click();
      await expect(page.getByTestId("history-position")).toHaveText("Live");
      await expect(page.getByTestId("history-slider")).toHaveValue("3");
      expect(await shapesOf(page)).toHaveLength(3);
      expect(figuresIn(await exportSvg(page))).toHaveLength(3);
    });
  } finally {
    await context.close();
  }
});
