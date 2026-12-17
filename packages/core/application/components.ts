import type { RouteParams } from "../router/definitions";
import type { ValidationSchemas, ValidatedInputs } from "../http/validation";
import { trackResponseWork } from "../http/response-work";
import type { Router } from "./router";

// Private brands keep TypeScript's structural typing from accepting object literals.
export abstract class Service {
  declare private readonly serviceBrand: void;
  async start(): Promise<void> {}
  async stop(): Promise<void> {}
}

export type Component<T> = (new (...args: any[]) => T) & {
  readonly inject?: readonly Component<Service>[];
};

export abstract class Controller {
  declare private readonly controllerBrand: void;
}

export abstract class Validator {
  declare private readonly validatorBrand: void;
  abstract readonly schemas: ValidationSchemas;
  readonly bodyRequired: boolean = false;
}

export abstract class Probe {
  declare private readonly probeBrand: void;
  abstract check(): boolean | Promise<boolean>;
}

export abstract class Next {
  declare private readonly nextBrand: void;
  abstract run(): Promise<Response>;
}

export abstract class Middleware {
  declare private readonly middlewareBrand: void;
  abstract handle(
    context: HttpContext,
    next: Next,
  ): Response | Promise<Response>;
}

export abstract class Guard {
  declare private readonly guardBrand: void;
  abstract allows(context: HttpContext): boolean | Promise<boolean>;
}

export abstract class RouteGroup {
  declare private readonly groupBrand: void;
  readonly prefix: string = "";
  readonly middleware: readonly Component<Middleware>[] = [];
  readonly guards: readonly Component<Guard>[] = [];
  abstract register(router: Router): void | Promise<void>;
}

export abstract class Module {
  declare private readonly moduleBrand: void;
  readonly services: readonly Component<Service>[] = [];
  readonly groups: readonly Component<RouteGroup>[] = [];
  readonly middleware: readonly Component<Middleware>[] = [];
  readonly guards: readonly Component<Guard>[] = [];
  readonly probes: readonly Component<Probe>[] = [];
}

export class HttpContext<
  Path extends string = string,
  V extends Validator = Validator,
> {
  readonly state = new Map<string, unknown>();
  readonly validated: ValidatedInputs<V["schemas"]>;
  constructor(
    readonly request: Request,
    readonly params: RouteParams<Path>,
    readonly query: URLSearchParams,
    readonly requestId: string,
    readonly pathname: string,
    /** Cooperative shutdown, independent of client cancellation. */
    readonly draining: AbortSignal = new AbortController().signal,
  ) {
    this.validated = Object.create(null);
  }

  get headers(): Headers {
    return this.request.headers;
  }
  get method(): string {
    return this.request.method;
  }
  get signal(): AbortSignal {
    return this.request.signal;
  }

  track(response: Response, producer: Promise<unknown>): Response {
    return trackResponseWork(response, producer);
  }
}
