import { createProjectsRouteHandlers } from "../../../lib/api/project-route-handlers";
import { onRequest, type ServerComposition } from "../../../lib/server/composition";

const handlers = (app: ServerComposition) => createProjectsRouteHandlers(app.repository);

export const GET = onRequest(app => handlers(app).GET);
export const POST = onRequest(app => handlers(app).POST);
