import { createTaskAcceptanceRouteHandlers } from "../../../../../lib/api/task-action-handlers";
import { serverComposition } from "../../../../../lib/server/composition";

const handlers = createTaskAcceptanceRouteHandlers(serverComposition.taskAcceptanceService);

export const POST = handlers.POST;
