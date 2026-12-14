import { createTaskHumanInputRouteHandlers } from "../../../../../lib/api/task-action-handlers";
import { onRequest, type ServerComposition } from "../../../../../lib/server/composition";

const handlers = (app: ServerComposition) => createTaskHumanInputRouteHandlers({
  findLatestRun: (taskId) => app.repository.findLatestRun(taskId),
  submit: (input) => app.humanInputService.submit(input),
});

export const POST = onRequest(app => handlers(app).POST);
