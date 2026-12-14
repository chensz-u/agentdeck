import { createProjectRouteHandlers } from "../../../../lib/api/project-route-handlers";
import { onRequest, type ServerComposition } from "../../../../lib/server/composition";

const handlers = (app: ServerComposition) => createProjectRouteHandlers(app.repository);

export const GET = onRequest(app => handlers(app).GET);
