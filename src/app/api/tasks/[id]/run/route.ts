import { createTaskRunRouteHandlers } from "../../../../../lib/api/task-action-handlers";
import { onRequest, type ServerComposition } from "../../../../../lib/server/composition";

const handlers = (app: ServerComposition) => createTaskRunRouteHandlers({
  launch: (id) => app.scheduler.launch(id),
  cancelQueued: (id) => app.scheduler.cancelQueued(id),
});

export const POST = onRequest(app => handlers(app).POST);
export const DELETE = onRequest(app => handlers(app).DELETE);
