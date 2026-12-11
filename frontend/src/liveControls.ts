// The live pages show the session controls disabled: the dev API would write the command to
// .tmp/session-commands.json, but no daemon code reads that file, so nothing would happen.

export const CONTROLS_NOT_CONNECTED =
  "Not connected yet: the daemon doesn't read these commands. To stop a running session, stop the daemon process.";
