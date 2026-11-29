# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.2.0] - 2026-11-28

### Added

- Authorship check: the server rejects an operation whose stamp replica differs from the replica of its connection (`invalid_op`).
- Per-IP and room limits: at most 20 connections per remote address, 1000 rooms per server, and a `server_full` reply when a new room would exceed it.
- Log compaction: a snapshot every 500 operations per room, after which older operations and snapshots are deleted.
- Welcome size limit: a join whose welcome frame would exceed 1 MiB of UTF-16 code units gets `room_too_large` and is closed with 1009. The client shows a `room too large` state and does not reconnect.
- `opId` on `invalid_op` errors, so the client removes exactly the rejected operation from its outbox.
- Cursor cap: the client tracks at most 64 peers and evicts the least recently seen one.
- SVG export: the **Export SVG** button downloads `whiteboard.svg` with the visible shapes.
- Stroke moves: the select tool drags a stroke by writing last-writer-wins `dx` and `dy` offsets. The points are not changed.
- Time-travel slider: a read-only view of the session at an earlier position, with a Live button to return. History is capped at 20 000 operations and checkpoints are taken every 500.
- End-to-end coverage of SVG export and the time-travel slider.

### Fixed

- The server reports replayed operations as duplicates instead of broadcasting them again, and keeps broadcasting when a snapshot write fails.
- The client drops operations that the server rejects with `invalid_op` from its outbox, so they are not resent on reconnect.

## [0.1.0] - 2026-11-24

### Added

- `@collab-canvas/crdt`: a hand-written document CRDT with last-writer-wins registers per field, Lamport stamps with a replica tie-break, idempotent operations, tombstones, snapshots and a strict operation validator.
- `@collab-canvas/server`: a WebSocket server (`ws`) with rooms, frame validation, per-connection rate limits, heartbeat, and a SQLite operation log with periodic snapshots (`node:sqlite`).
- `@collab-canvas/web`: a React and Vite canvas client for rectangles, ellipses and freehand strokes, with select, move, delete and recolour, and automatic reconnection.
- Live presence cursors for each member of a room.
- A Playwright end-to-end test with two browser contexts in one room.
- GitHub Actions CI on Node 22 and 24: typecheck, lint, unit tests, client build and `npm audit`, plus an end-to-end job on Node 22.

### Known limitations

See the "Limitations" section of [README.md](README.md).
