import { createTaskRetryRouteHandlers } from "../../../../../lib/api/task-action-handlers";
import { onRequest, type ServerComposition } from "../../../../../lib/server/composition";

const handlers = (app: ServerComposition) => createTaskRetryRouteHandlers(app.taskService);

export const POST = onRequest(app => handlers(app).POST);
