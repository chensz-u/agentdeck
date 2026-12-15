import { RunEventBus } from "./run-event-bus";
import { assertRunId, RunEventStore, type RunEvent } from "./run-event-store";

type RunEventsHandlerOptions = {
  store: RunEventStore;
  bus: RunEventBus;
};

type RouteContext = {
  params: Promise<{ id: string }>;
};

const encoder = new TextEncoder();

function formatEvent(event: RunEvent): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(event)}\nid: ${event.sequence}\n\n`);
}

/** Creates an SSE handler with injectable dependencies for route-level tests. */
export function createRunEventsHandler({ store, bus }: RunEventsHandlerOptions) {
  return async function GET(request: Request, context: RouteContext): Promise<Response> {
    const { id } = await context.params;
    const rawCursor = request.headers.get("Last-Event-ID") ?? "0";
    const after = Number(rawCursor);
    if (!/^\d+$/.test(rawCursor) || !Number.isSafeInteger(after)) {
      return Response.json({ error: "Invalid event cursor" }, { status: 400 });
    }

    try {
      assertRunId(id);
    } catch (error) {
      if (error instanceof TypeError && error.message === "Invalid run id") {
        return Response.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }

    let detach: () => void = () => {};
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        if (request.signal.aborted) {
          controller.close();
          return;
        }
        let closed = false;
        let replaying = true;
        let lastSentSequence = after;
        const queued: RunEvent[] = [];
        const send = (event: RunEvent) => {
          if (event.sequence > lastSentSequence) {
            lastSentSequence = event.sequence;
            controller.enqueue(formatEvent(event));
          }
        };

        const unsubscribe = bus.subscribe(id, (event) => {
          if (replaying) {
            queued.push(event);
          } else {
            send(event);
          }
        });
        const abort = () => {
          detach();
          controller.close();
        };
        detach = () => {
          closed = true;
          request.signal.removeEventListener("abort", abort);
          unsubscribe();
        };
        request.signal.addEventListener("abort", abort, { once: true });

        try {
          const replayed = await store.replay(id, after);
          if (closed) return;
          [...replayed, ...queued]
            .sort((left, right) => left.sequence - right.sequence)
            .forEach(send);
          replaying = false;
        } catch (error) {
          detach();
          controller.error(error);
        }
      },
      cancel() {
        detach();
      },
    });

    return new Response(stream, {
      headers: {
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Content-Type": "text/event-stream; charset=utf-8",
      },
    });
  };
}
