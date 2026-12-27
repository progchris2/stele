import type { Logger } from "../services/logger/logger";
import { HttpException } from "../http/http.exception";
import type { RouteParams } from "../router/definitions";
import type { ValidationSchemas, ValidatedInputs } from "../http/validation";
import { trackResponseWork } from "../http/response-work";
import type { Dependencies, Dependency, FrameworkComponent } from "./providers";
import type { Router } from "./router";

// Private brands keep TypeScript's structural typing from accepting object literals.
export abstract class Service {
  declare private readonly serviceBrand: void;
  async start(): Promise<void> {}
  async stop(): Promise<void> {}
}

export type Component<T> = (new (...args: any[]) => T) & {
  readonly inject?: readonly Dependency[];
};

/** Check constructor dependencies at the declaration with satisfies Inject<typeof MyClass>. */
export type Inject<T extends abstract new (...args: any[]) => object> =
  Dependencies<ConstructorParameters<T>>;

// A single-service array is common in 1.0 applications. For multiple
// dependencies, require a tuple: widening [A, B] to (A | B)[] loses order.
type Matches<
  T extends Component<object>,
  D extends readonly Dependency[],
> = number extends D["length"]
  ? [D[number]] extends [never]
    ? [] extends Inject<T>
      ? true
      : false
    : Inject<T>["length"] extends 0 | 1
      ? readonly [D[number]] extends Inject<T>
        ? true
        : false
      : false
  : D extends Inject<T>
    ? true
    : false;

// Plain classes are wired externally. Only services can be injected directly
// among framework components, and their static declarations still need checking.
type DependencyIssue<D, Seen> = D extends new (
  ...args: any[]
) => FrameworkComponent
  ? D extends Component<Service>
    // The application supplies the built-in logger adapter.
    ? D extends typeof Logger
      ? typeof Logger extends D ? never : InjectionIssue<D, Seen>
      : InjectionIssue<D, Seen>
    : D
  : never;

// Follow constructor declarations before the registry erases their concrete
// types. The runtime resolver diagnoses cycles and reports the full path.
type InjectionIssue<T, Seen = never> =
  T extends Component<object>
    ? T extends Seen
      ? never
      : T extends {
            readonly inject: infer D extends readonly Dependency[];
          }
        ? Matches<T, D> extends true
          ? DependencyIssue<D[number], Seen | T>
          : T
        : [] extends ConstructorParameters<T>
          ? never
          : T
    : never;

type Checked<Issue> = [Issue] extends [never]
  ? unknown
  : {
      readonly "Check static inject order and use as const": Issue;
    };

export type CheckedInjection<T> = Checked<InjectionIssue<T>>;
export type CheckedDependencies<D extends readonly Dependency[]> = Checked<
  DependencyIssue<D[number], never>
>;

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
    /** Remote socket IP address provided by the HTTP transport, when available. */
    readonly clientIp?: string,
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

  streamBody(limit?: number): ReadableStream<Uint8Array> {
    const body = this.request.body;
    if (body === null) {
      return new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } });
    }
    if (limit === undefined) {
      return body;
    }
    let counted = 0;
    return body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          counted += chunk.byteLength;
          if (counted > limit) {
            controller.error(
              new HttpException({ status: 413, code: "PAYLOAD_TOO_LARGE" }),
            );
          } else {
            controller.enqueue(chunk);
          }
        },
      }),
    );
  }
}
