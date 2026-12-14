import { createRunEventsHandler } from "../../../../../lib/services/run-events-sse";
import { onRequest } from "../../../../../lib/server/composition";

export const GET = onRequest(app => createRunEventsHandler({
  store: app.runEventStore,
  bus: app.runEventBus,
}));
