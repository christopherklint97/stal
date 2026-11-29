import { createStart } from "@tanstack/react-start";

// The app renders on the phone from its own IndexedDB copy (offline first); the server only
// sends the document shell.
export const startInstance = createStart(() => ({ defaultSsr: false }));
