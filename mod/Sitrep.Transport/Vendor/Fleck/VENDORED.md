# Vendored: Fleck

Source: https://github.com/statianzo/Fleck
License: MIT (see `LICENSE` in this directory)
Vendored version: tag `1.2.0`, commit `45672e0781974bb04dbad1b94320756a33c60a6d` (2021-04-21)
Vendored files: `src/Fleck/**/*.cs` from the upstream repo, unmodified except for:

1. A namespace rename (`Fleck` → `Sitrep.Vendor.Fleck`, `Fleck.Handlers` →
   `Sitrep.Vendor.Fleck.Handlers`, `Fleck.Helpers` → `Sitrep.Vendor.Fleck.Helpers`).
2. A leading `#nullable disable` pragma in every file (Fleck predates nullable
   reference types; `Sitrep.Transport` builds with `<Nullable>enable</Nullable>`,
   and without this pragma the vendored tree alone emits ~40 CS86xx warnings that
   would drown out anything real from our own code).

3. `WebSocketServer.cs`: the accept loop restarts itself after any failure
   (always, with backoff, on a dedicated thread, with a watchdog for a loop that
   stopped without reporting), and exposes `IsListening` / `ListeningChanged`.
   Upstream only restarts when `RestartAfterListenError` is set, leaks the
   failed socket, and never rebinds the same way. Re-apply this on an update.

4. `WebSocketConnection.cs` and `IWebSocketConnection.cs`: `Abort()` closes the
   socket without queueing a close frame, because a close frame waits behind a
   write that never completes. Re-apply this on an update.

5. `WebSocketConnection.cs`, `Handlers/Hybi13Handler.cs`, `HandlerFactory.cs`
   and `WebSocketServer.cs`: a connection the peer ends is logged at Info from
   the read side (0 bytes read, a read `IOException` or `WebSocketException`,
   or a close frame with its code and reason), with the bytes and frames
   received on it. Upstream logs those paths at Debug and discards the close
   frame's code and reason. Re-apply this on an update.

6. `SocketWrapper.cs`, `WebSocketConnection.cs` and
   `IWebSocketConnection.cs`: `HasSendRoom` says whether the socket would take
   more bytes now, which tells a write held up by the peer from one this process
   has not got round to. Re-apply this on an update.

7. `WebSocketServer.cs` and `WebSocketConnection.cs`: `Admit` is asked about each
   parsed request before a handler is chosen, and a refused one is answered 403
   and closed without `OnOpen`. Upstream accepts every `Origin` and `Host`.
   Re-apply this on an update.

No other lines were touched, logic, formatting, and behavior are untouched.

## Why source, not a NuGet/DLL reference

KSP loads every DLL under `GameData/` into a single Mono AppDomain and resolves
assembly names first-registered-wins. A bundled `Fleck.dll` would collide with any
other installed mod that also bundles Fleck (or a different version of it),
non-deterministically picking one binary for both. Compiling Fleck's source directly
into `Sitrep.Transport.dll` under a private namespace avoids the collision entirely,
nothing outside this assembly can see or depend on a type named `Fleck.*`.

## Updating

To pick up a newer Fleck release: re-clone upstream at the desired tag, copy
`src/Fleck/**/*.cs` over this directory (preserving `Handlers/`, `Helpers/`,
`Interfaces/` subfolders), re-run the same namespace rename, and update the
version/commit noted above.
