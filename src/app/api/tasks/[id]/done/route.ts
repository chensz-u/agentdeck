import { createTaskMarkDoneRouteHandlers } from "../../../../../lib/api/task-action-handlers";
import { onRequest } from "../../../../../lib/server/composition";

export const POST = onRequest(app => createTaskMarkDoneRouteHandlers(app.taskLifecycleService).POST);
