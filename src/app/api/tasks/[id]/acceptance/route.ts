import { createTaskAcceptanceRouteHandlers } from "../../../../../lib/api/task-action-handlers";
import { onRequest, type ServerComposition } from "../../../../../lib/server/composition";

const handlers = (app: ServerComposition) => createTaskAcceptanceRouteHandlers(app.taskAcceptanceService);

export const POST = onRequest(app => handlers(app).POST);
