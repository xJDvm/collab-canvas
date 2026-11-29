import {
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Point, Shape } from "@collab-canvas/crdt";
import { History } from "./history.js";
import { colourFor, sessionName } from "./identity.js";
import { Connection, roomFromHash, statusKind, type ConnectionView } from "./net.js";
import type { Cursor } from "./render.js";
import { draw, fitCanvas } from "./render.js";
import { PALETTE, Tools, type Colour, type ToolId } from "./tools.js";
import { toSvg } from "./svg.js";

declare global {
  interface Window {
    /** Read-only hook for end-to-end tests. Only defined in development builds. */
    __ccDebug?: { shapes: () => readonly Shape[] };
  }
}

const TOOL_BUTTONS: readonly { readonly id: ToolId; readonly label: string }[] = [
  { id: "rect", label: "Rectangle" },
  { id: "ellipse", label: "Ellipse" },
  { id: "pen", label: "Pen" },
  { id: "select", label: "Select" },
];

const PRIMARY_BUTTON = 0;

/** File name of an exported board. */
const EXPORT_FILE_NAME = "whiteboard.svg";

/**
 * How long the object URL of an export stays alive. Revoking it in the same
 * task as the click can cancel the download in some browsers.
 */
const EXPORT_URL_LIFETIME_MS = 1000;

/** Offers the board as an SVG file download, then releases the object URL. */
function downloadSvg(shapes: readonly Shape[]): void {
  const blob = new Blob([toSvg(shapes)], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = EXPORT_FILE_NAME;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, EXPORT_URL_LIFETIME_MS);
}

/** The view shown before the first connection event. */
const INITIAL_VIEW: ConnectionView = {
  status: "connecting",
  shapes: [],
  cursors: [],
  history: null,
};

/** A past position of the session, as chosen with the history slider. */
interface Scrub {
  /** The history the position belongs to; a reconnect starts a new one. */
  readonly history: History;
  /** Number of recorded operations applied to the board. */
  readonly position: number;
}

/** The display name and colour of this tab. The name is kept for the session. */
function localIdentity(): { readonly name: string; readonly colour: string } {
  const name = sessionName(() => window.sessionStorage);
  return { name, colour: colourFor(name) };
}

/** WebSocket endpoint on the page's own origin; the dev server proxies `/ws`. */
function socketUrl(): string {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${window.location.host}/ws`;
}

/** A random replica id of 32 hex digits, valid for the CRDT. */
function newReplicaId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Pointer position relative to the canvas, in CSS pixels. */
function pointOn(canvas: HTMLCanvasElement, event: ReactPointerEvent<HTMLCanvasElement>): Point {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

/** The people on the canvas: this tab first, then every peer whose cursor is live. */
function PresenceList({
  name,
  colour,
  cursors,
}: {
  readonly name: string;
  readonly colour: string;
  readonly cursors: readonly Cursor[];
}) {
  return (
    <aside className="presence" aria-label="People on this canvas" data-testid="presence-list">
      <ul>
        <li>
          <span className="presence-dot" style={{ backgroundColor: colour }} aria-hidden="true" />
          <span>{name} (you)</span>
        </li>
        {cursors.map((cursor) => (
          <li key={cursor.replica}>
            <span
              className="presence-dot"
              style={{ backgroundColor: cursor.color }}
              aria-hidden="true"
            />
            <span>{cursor.name}</span>
          </li>
        ))}
      </ul>
    </aside>
  );
}

/** The whiteboard: toolbar, connection badge, presence list and a full-viewport canvas. */
export function App() {
  const [room] = useState(() => roomFromHash(window.location.hash));
  const [identity] = useState(localIdentity);
  const [view, setView] = useState<ConnectionView>(INITIAL_VIEW);
  const { shapes, history } = view;
  const [tool, setTool] = useState<ToolId>("rect");
  const [colour, setColour] = useState<Colour>(PALETTE[0]);
  const [scrub, setScrub] = useState<Scrub | null>(null);
  // The slider shows a past position only while it belongs to the current history.
  const viewing = scrub !== null && scrub.history === history ? scrub : null;
  const readOnly = viewing !== null;
  // Null while live. A past position never changes, so it is rebuilt only when the slider moves.
  const frozenShapes = useMemo(
    () => (viewing === null ? null : viewing.history.stateAt(viewing.position)),
    [viewing],
  );
  const [, refresh] = useReducer((revision: number) => revision + 1, 0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const toolsRef = useRef<Tools | null>(null);
  const connectionRef = useRef<Connection | null>(null);

  useEffect(() => {
    const connection = new Connection({
      url: socketUrl(),
      room,
      replica: newReplicaId(),
      name: identity.name,
      colour: identity.colour,
      onChange: setView,
    });
    connectionRef.current = connection;
    toolsRef.current = new Tools(connection);
    connection.start();
    return () => {
      connection.close();
      connectionRef.current = null;
      toolsRef.current = null;
    };
  }, [room, identity]);

  useEffect(() => {
    window.addEventListener("resize", refresh);
    return () => {
      window.removeEventListener("resize", refresh);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Delete" && !readOnly) {
        toolsRef.current?.deleteSelection(shapes);
        refresh();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [shapes, readOnly]);

  useEffect(() => {
    if (!import.meta.env.DEV) {
      return;
    }
    window.__ccDebug = { shapes: () => shapes };
    return () => {
      delete window.__ccDebug;
    };
  }, [shapes]);

  // Runs after every render, so the frame always matches the latest state and gesture.
  useEffect(() => {
    const canvas = canvasRef.current;
    const tools = toolsRef.current;
    if (canvas === null || tools === null) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
      return;
    }
    const { width, height } = canvas.getBoundingClientRect();
    fitCanvas(ctx, width, height, window.devicePixelRatio);
    if (frozenShapes === null) {
      draw(ctx, tools.displayShapes(shapes), tools.selection, view.cursors);
    } else {
      draw(ctx, frozenShapes, null, view.cursors);
    }
  });

  const chooseTool = (next: ToolId): void => {
    setTool(next);
    toolsRef.current?.setTool(next);
    refresh();
  };

  const chooseColour = (next: Colour): void => {
    setColour(next);
    if (!readOnly) {
      toolsRef.current?.setColour(next, shapes);
    }
    refresh();
  };

  const deleteSelected = (): void => {
    if (!readOnly) {
      toolsRef.current?.deleteSelection(shapes);
    }
    refresh();
  };

  /**
   * Shows the board after `position` operations. Any gesture in progress is
   * dropped, so nothing is committed while the past is on screen.
   */
  const scrubTo = (position: number): void => {
    if (history === null) {
      return;
    }
    toolsRef.current?.setTool(tool);
    setScrub({ history, position });
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (event.button !== PRIMARY_BUTTON || readOnly) {
      return;
    }
    const canvas = event.currentTarget;
    canvas.setPointerCapture(event.pointerId);
    toolsRef.current?.pointerDown(pointOn(canvas, event), shapes);
    refresh();
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const point = pointOn(event.currentTarget, event);
    toolsRef.current?.pointerMove(point);
    connectionRef.current?.updatePresence(point);
    refresh();
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!readOnly) {
      toolsRef.current?.pointerUp(pointOn(event.currentTarget, event), shapes);
    }
    refresh();
  };

  return (
    <div className="app">
      <header className="toolbar" role="toolbar" aria-label="Drawing tools">
        <div className="tool-group">
          {TOOL_BUTTONS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className="tool-button"
              data-testid={`tool-${id}`}
              aria-pressed={tool === id}
              onClick={() => {
                chooseTool(id);
              }}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className="tool-button"
            data-testid="tool-delete"
            disabled={readOnly}
            onClick={deleteSelected}
          >
            Delete
          </button>
          <button
            type="button"
            className="tool-button"
            data-testid="export-svg"
            onClick={() => {
              downloadSvg(frozenShapes ?? shapes);
            }}
          >
            Export SVG
          </button>
        </div>
        <div className="palette" role="group" aria-label="Colour">
          {PALETTE.map((hex) => (
            <button
              key={hex}
              type="button"
              className="swatch"
              data-testid={`color-${hex.slice(1)}`}
              aria-label={`Colour ${hex}`}
              aria-pressed={colour === hex}
              disabled={readOnly}
              style={{ backgroundColor: hex }}
              onClick={() => {
                chooseColour(hex);
              }}
            />
          ))}
        </div>
      </header>
      <span
        className={`badge badge-${statusKind(view.status)}`}
        data-testid="connection-status"
        data-status={statusKind(view.status)}
        role="status"
      >
        {view.status}
      </span>
      <PresenceList name={identity.name} colour={identity.colour} cursors={view.cursors} />
      <div className="history-bar" role="group" aria-label="Session history">
        <input
          type="range"
          className="history-slider"
          data-testid="history-slider"
          aria-label="Board at a point in the session"
          min={0}
          max={history?.length ?? 0}
          value={viewing?.position ?? history?.length ?? 0}
          disabled={history === null}
          onChange={(event) => {
            scrubTo(Number(event.target.value));
          }}
        />
        <output className="history-position" data-testid="history-position">
          {viewing === null ? "Live" : `${viewing.position} of ${viewing.history.length}`}
        </output>
        <button
          type="button"
          className="tool-button"
          data-testid="history-live"
          disabled={!readOnly}
          onClick={() => {
            setScrub(null);
          }}
        >
          Live
        </button>
      </div>
      <canvas
        ref={canvasRef}
        className={readOnly ? "canvas canvas-read-only" : "canvas"}
        data-testid="canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      />
    </div>
  );
}
