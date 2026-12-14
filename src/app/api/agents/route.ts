import { createAgentRouteHandlers } from "../../../lib/api/agent-route-handlers";
import { onRequest } from "../../../lib/server/composition";

export const GET = onRequest(app => createAgentRouteHandlers(app.agentRegistry).GET);
