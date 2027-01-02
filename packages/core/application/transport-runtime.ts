import { withDeadline } from "../services/deadline";
import type { OperationDispatcher } from "./operation-dispatch";
import {
  OperationError,
  type TransportHost,
  type TransportInstance,
  type UpgradeAdapter,
} from "./transport-contract";
import type { TransportRegistry } from "./transport-registry";

type State = "idle" | "opening" | "ready" | "active" | "withdrawn";

/** One execution. The caller owns the startup deadline and signals withdrawal. */
export class TransportRuntime {
  private state: State = "idle";
  private readonly stop = new AbortController();
  private readonly instances = new Set<TransportInstance>();
  private readonly upgrades = new Map<string, UpgradeAdapter>();
  private errors: unknown[] = [];
  private opening: Promise<void> | undefined;
  private closing: Promise<unknown[]> | undefined;

  constructor(
    private readonly registry: TransportRegistry,
    private readonly dispatchers: ReadonlyMap<string, OperationDispatcher>,
    private readonly withdrawal: AbortSignal,
    private readonly onFatal: (error: Error) => void,
  ) {
    if (withdrawal.aborted) this.withdraw();
    else withdrawal.addEventListener("abort", this.withdraw, { once: true });
  }

  async open(mode: TransportHost["mode"]): Promise<void> {
    if (this.state !== "idle")
      throw new Error("Cannot reopen transport runtime");
    this.state = "opening";
    // Publish ownership before running any adapter code, including fatal callbacks.
    this.opening = Promise.resolve().then(() => this.acquire(mode));
    try {
      await this.opening;
      this.stop.signal.throwIfAborted();
      this.state = "ready";
    } catch (error) {
      this.withdraw();
      const failures = await this.cleanup();
      if (failures.length) {
        throw new AggregateError(
          [error, ...failures],
          "Transport acquisition and rollback failed",
          { cause: error },
        );
      }
      throw error;
    } finally {
      this.opening = undefined;
    }
  }

  private async acquire(mode: TransportHost["mode"]) {
    for (const definition of this.registry.definitions) {
      this.stop.signal.throwIfAborted();
      const dispatcher = this.dispatchers.get(definition.name);
      if (!dispatcher)
        throw new Error(`Missing dispatcher for ${definition.name}`);
      const { endpoint } = definition;
      const host: TransportHost = {
        mode,
        signal: this.stop.signal,
        draining: dispatcher.draining,
        accepting: () => this.accepting(),
        ...(endpoint.kind === "http" &&
          endpoint.upgrade && {
            sessionMetrics: dispatcher.sessionMetrics,
          }),
        dispatch: (operation, input, meta) =>
          this.accepting()
            ? dispatcher.dispatch(operation, input, meta)
            : Promise.reject(new OperationError("unavailable")),
        dispatchStream: (operation, io, meta) =>
          this.accepting()
            ? dispatcher.dispatchStream(operation, io, meta)
            : Promise.reject(new OperationError("unavailable")),
        fatal: (error) => {
          if (this.state === "withdrawn") return;
          this.retire(error);
          this.onFatal(error);
        },
      };
      if (mode === "network" && endpoint.kind === "listener")
        Object.defineProperty(host, "sessionMetrics", {
          enumerable: true,
          get: () => dispatcher.sessionMetrics,
        });
      const instance = definition.create(host);
      this.instances.add(instance);
      this.stop.signal.throwIfAborted();
      await instance.open();
      this.stop.signal.throwIfAborted();
      if (endpoint.kind === "http" && endpoint.upgrade) {
        const adapter = instance.upgrade;
        if (
          !adapter ||
          typeof adapter.tryReserve !== "function" ||
          typeof adapter.releaseReservation !== "function" ||
          typeof adapter.open !== "function" ||
          typeof adapter.message !== "function" ||
          typeof adapter.drain !== "function" ||
          typeof adapter.close !== "function"
        )
          throw new TypeError(`Invalid upgrade adapter for ${definition.name}`);
        this.upgrades.set(endpoint.path, adapter);
      }
    }
  }

  upgradeFor(path: string): UpgradeAdapter | undefined {
    return this.accepting() ? this.upgrades.get(path) : undefined;
  }

  activate(): void {
    if (this.state !== "ready") throw new Error("Transports are not ready");
    this.state = "active";
  }

  accepting(): boolean {
    return this.state === "active";
  }

  readonly withdraw = (): void => {
    this.retire(this.withdrawal.reason);
  };

  private retire(reason: unknown) {
    if (this.state === "withdrawn") return;
    this.state = "withdrawn";
    this.upgrades.clear();
    this.withdrawal.removeEventListener("abort", this.withdraw);
    for (const dispatcher of this.dispatchers.values()) dispatcher.withdraw();
    this.stop.abort(reason);
    for (const instance of this.instances) {
      try {
        instance.withdraw();
      } catch (error) {
        this.errors.push(error);
      }
    }
  }

  hasPendingWork(): boolean {
    if (this.opening || this.closing) return true;
    for (const dispatcher of this.dispatchers.values())
      if (dispatcher.hasPendingWork()) return true;
    for (const instance of this.instances)
      if (this.state === "withdrawn" || instance.hasPendingWork()) return true;
    return false;
  }

  async close(deadline: number): Promise<void> {
    this.withdraw();
    const failures = await this.cleanup(deadline);
    if (failures.length)
      throw new AggregateError(failures, "Transport cleanup failed");
  }

  private async cleanup(deadline?: number) {
    const work = (this.closing ??= this.release().finally(() => {
      this.closing = undefined;
    }));
    try {
      const remaining =
        deadline === undefined ? undefined : deadline - performance.now();
      if (remaining !== undefined && remaining <= 0) this.abortOperations();
      const errors =
        remaining === undefined
          ? await work
          : await withDeadline(() => work, Math.max(0, remaining));
      // Only a waiter that saw the result can acknowledge late cleanup errors.
      if (this.errors === errors) this.errors = [];
      return errors;
    } catch (error) {
      this.abortOperations();
      if (this.errors.length)
        throw new AggregateError(
          [error, ...this.errors],
          "Transport cleanup deadline exceeded",
          { cause: error },
        );
      throw error;
    }
  }

  private abortOperations() {
    const reason = new Error("Transport shutdown deadline exceeded");
    for (const dispatcher of this.dispatchers.values())
      dispatcher.abort(reason);
  }

  private async release() {
    // open() reports the acquisition failure. Never close underneath an open
    // that may still bind a listener or an operation still using its scope.
    await this.opening?.catch(() => undefined);
    await Promise.all([...this.dispatchers.values()].map((d) => d.settled()));
    for (const instance of [...this.instances].reverse()) {
      try {
        await instance.close();
      } catch (error) {
        this.errors.push(error);
      }
      try {
        if (!instance.hasPendingWork()) this.instances.delete(instance);
      } catch (error) {
        this.errors.push(error);
      }
    }
    if (this.instances.size && !this.errors.length)
      this.errors.push(new Error("Transport work still pending"));
    return this.errors;
  }
}
