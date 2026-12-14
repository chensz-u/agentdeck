import { createTaskMarkMergeReadyRouteHandlers } from "../../../../../lib/api/task-action-handlers";
import { onRequest } from "../../../../../lib/server/composition";

export const POST = onRequest(app => createTaskMarkMergeReadyRouteHandlers(app.taskLifecycleService).POST);
