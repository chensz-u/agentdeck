import { createTaskDetailRouteHandlers } from "../../../../lib/api/task-route-handlers";
import { onRequest, type ServerComposition } from "../../../../lib/server/composition";

const handlers = (app: ServerComposition) => createTaskDetailRouteHandlers(app.repository, app.reviewService);

export const GET = onRequest(app => handlers(app).GET);
