import { createDashboardRouteHandlers } from "../../../lib/api/task-route-handlers";
import { onRequest } from "../../../lib/server/composition";

export const GET = onRequest(app => createDashboardRouteHandlers(app.repository, app.scheduler.limit).GET);
