import { createTaskStopRouteHandlers } from "../../../../../lib/api/task-action-handlers";
import { onRequest, type ServerComposition } from "../../../../../lib/server/composition";

const handlers = (app: ServerComposition) => createTaskStopRouteHandlers({
  stop: (taskId, runId) => app.runService.stopTask(taskId, runId),
});

export const POST = onRequest(app => handlers(app).POST);
