import type { RunEvent } from "./run-event-store";

type Subscriber = (event: RunEvent) => void;

/** Process-local fan-out for events that have already been persisted. */
export class RunEventBus {
  private readonly subscribers = new Map<string, Set<Subscriber>>();

  publish(event: RunEvent): void {
    const listeners = this.subscribers.get(event.runId);
    if (!listeners) return;
    for (const subscriber of listeners) {
      try {
        subscriber(event);
      } catch (error) {
        // SQLite has already committed. A broken stream must not fail the write or other readers.
        this.remove(event.runId, listeners, subscriber);
        console.error(`Run event subscriber failed for ${event.runId} at ${event.sequence}`, error);
      }
    }
  }

  subscribe(runId: string, subscriber: Subscriber): () => void {
    const listeners = this.subscribers.get(runId) ?? new Set<Subscriber>();
    listeners.add(subscriber);
    this.subscribers.set(runId, listeners);

    return () => this.remove(runId, listeners, subscriber);
  }

  private remove(runId: string, listeners: Set<Subscriber>, subscriber: Subscriber): void {
    if (listeners.delete(subscriber) && listeners.size === 0) this.subscribers.delete(runId);
  }
}
