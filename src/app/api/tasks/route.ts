import { createTaskRouteHandlers } from "../../../lib/api/task-route-handlers";
import { onRequest, type ServerComposition } from "../../../lib/server/composition";

const handlers = (app: ServerComposition) => createTaskRouteHandlers(app.repository, app.agentRegistry);

export const GET = onRequest(app => handlers(app).GET);
export const POST = onRequest(app => handlers(app).POST);
