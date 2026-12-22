# Gonogo mod: install and session recording

## What this is
A telemetry mod that streams KSP data over a delayed WebSocket. It can also
record everything it sees (data and scene changes) to a file, so a session can be
replayed headlessly. Recording is off by default.

## Install
Copy the mod's `Gonogo` folder into your KSP install's `GameData/`. KSP loads it
automatically on launch. To confirm it's there, `GameData/Gonogo/Plugins/`
should contain:

- `Gonogo.dll`
- `Sitrep.Contract.dll`
- `Sitrep.Core.dll`
- `Sitrep.Host.dll`
- `Sitrep.Transport.dll`

## Record a session
Turn recording on first. With KSP closed, open
`GameData/Gonogo/PluginData/gonogo.cfg` in your KSP install (create it if it is not
there) and set `enabled` in its `RECORDING` block, adding the block if it is missing:

```
RECORDING
{
	enabled = True
}
```

Set it back to `False` when you are done, since recording uses disk space on every
launch.

Capture broadly: the recording is most useful when it covers several scenes.
1. Launch KSP.
2. From the MAIN MENU, load a save.
3. Let it sit a moment so body data flows.
4. Flip through a scene or two (e.g. into the Tracking Station / VAB and back).
5. Do a QUICKLOAD (F9), this exercises the timeline-rewind case.
6. Quit.

A minute or two total is plenty. With recording on, the mod records the whole
session (data and every scene transition) to:

```
<KSP>/GameData/Gonogo/PluginData/recordings/session-<yyyyMMdd-HHmmss>.json
```

(written on quit / addon teardown: timestamp is UTC). A recording replays the
whole mod pipeline headlessly, with no game restarts.

## Watch it live
The mod serves `ws://0.0.0.0:8090` (all interfaces): reachable from another
device on the LAN at `ws://<this-KSP-machine-LAN-IP>:8090`. Connect any WS
client and send:

```json
{"type":"subscribe","topic":"trackingStation.bodies"}
```

## Notes
- `ws://` only (no TLS), with no password, bound to `0.0.0.0` (all LAN interfaces).
  Anything that reaches port 8090 can read the telemetry and control your game.
  Keep it on a network you trust and never forward it to the internet. The bind is
  hard-coded.
- If KSP fails to load the mod, check `KSP.log` (in the root of your KSP
  install) for the assembly-load error.
