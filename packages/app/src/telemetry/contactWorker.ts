/*
 * The contact worker's entry in this app's build: it answers the page's
 * contact sweeps, so no comms model is asked on the page's own thread.
 */
import {
  type ContactSweepRequest,
  createContactSweepHandler,
} from "@ksp-gonogo/core/contact-sweeps";

const handle = createContactSweepHandler((response) => postMessage(response));
addEventListener("message", (event: MessageEvent<ContactSweepRequest>) =>
  handle(event.data),
);
