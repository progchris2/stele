import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import type {
  ConditionConfig,
  Handler,
  HandlerRegistry,
  ResponseConfig,
  Route,
  RouteConfig,
  RoutesDocument,
} from "@stele/router/definitions";
import { isObject, isString } from "@/conf/guard";

export class RoutesLoader {
  constructor(
    private readonly filePaths: string | string[],
    private readonly handlers: HandlerRegistry = {},
  ) {}

  async load(): Promise<Route[]> {
    const routes: Route[] = [];

    for (const filePath of this.toFilePaths()) {
      let content: string;
      try {
        content = await readFile(filePath, "utf8");
      } catch (e) {
        throw new Error(`Failed to load routes file ${filePath}: ${e}`, {
          cause: e,
        });
      }

      const document = parse(content) as RoutesDocument;

      if (!document?.routes || !Array.isArray(document.routes)) {
        throw new Error(
          `Invalid routes file: expected a "routes" array in ${filePath}`,
        );
      }

      routes.push(
        ...document.routes.map((route, index) =>
          this.toRoute(route, index, filePath),
        ),
      );
    }

    return routes;
  }

  private toFilePaths() {
    return Array.isArray(this.filePaths) ? this.filePaths : [this.filePaths];
  }

  private toRoute(route: RouteConfig, index: number, filePath: string): Route {
    if (!route?.method || !route?.path) {
      throw new Error(
        `Invalid route at index ${index} in ${filePath}: "method" and "path" are required`,
      );
    }

    if (route.handlerKey) {
      const handler = this.handlers[route.handlerKey];

      if (!handler) {
        throw new Error(
          `No handler registered for route handlerKey "${route.handlerKey}" in ${filePath}`,
        );
      }

      return {
        method: route.method,
        path: route.path,
        handle: handler,
      };
    }

    const baseResponse = this.normalizeResponseConfig(route);

    const handle: Handler = (_req, ctx) => {
      const selectedResponse = this.resolveConditionalResponse(
        baseResponse,
        ctx,
      );
      const headers = this.interpolateHeaders(
        selectedResponse.headers ?? {},
        ctx,
      );
      const contentType = selectedResponse.contentType?.trim();
      const text = selectedResponse.text;
      const body = selectedResponse.json ?? selectedResponse.body;
      const status = selectedResponse.status ?? 200;

      if (isString(text)) {
        const renderedText = this.interpolateString(text, ctx);
        return new Response(renderedText, {
          status,
          headers: this.withContentType(
            headers,
            contentType,
            "text/plain; charset=utf-8",
          ),
        });
      }

      const renderedBody = this.interpolateValue(body ?? {}, ctx);

      if (contentType) {
        const payload = isString(renderedBody)
          ? renderedBody
          : JSON.stringify(renderedBody);
        return new Response(payload, {
          status,
          headers: this.withContentType(headers, contentType),
        });
      }

      return Response.json(renderedBody, {
        status,
        headers,
      });
    };

    return {
      method: route.method,
      path: route.path,
      handle,
    };
  }

  private normalizeResponseConfig(route: RouteConfig): ResponseConfig {
    const response = route.response ?? {};

    return {
      status: response.status ?? route.status,
      body: response.body ?? route.body,
      json: response.json ?? route.json,
      text: response.text ?? route.text,
      headers: {
        ...(route.headers ?? {}),
        ...(response.headers ?? {}),
      },
      contentType: response.contentType ?? route.contentType,
      when: response.when ?? route.when,
    };
  }

  private resolveConditionalResponse(
    baseResponse: ResponseConfig,
    ctx: Parameters<Handler>[1],
  ) {
    for (const branch of baseResponse.when ?? []) {
      if (this.matchesCondition(branch.if, ctx)) {
        return this.mergeResponseConfigs(baseResponse, branch.response);
      }
    }

    return baseResponse;
  }

  private mergeResponseConfigs(
    base: ResponseConfig,
    override: ResponseConfig,
  ): ResponseConfig {
    return {
      ...base,
      ...override,
      headers: {
        ...(base.headers ?? {}),
        ...(override.headers ?? {}),
      },
      when: base.when,
    };
  }

  private matchesCondition(
    condition: ConditionConfig,
    ctx: Parameters<Handler>[1],
  ) {
    if (
      condition.method &&
      condition.method.toUpperCase() !== ctx.method.toUpperCase()
    ) {
      return false;
    }

    if (condition.pathname && condition.pathname !== ctx.pathname) {
      return false;
    }

    if (!this.matchesRecord(condition.params, ctx.params)) {
      return false;
    }

    if (!this.matchesQuery(condition.query, ctx.query)) {
      return false;
    }

    return true;
  }

  private matchesRecord(
    expected: Record<string, unknown> | undefined,
    actual: Record<string, string>,
  ) {
    if (!expected) {
      return true;
    }

    for (const [key, value] of Object.entries(expected)) {
      const rendered = this.interpolateValue(value, {
        method: "",
        pathname: "",
        params: actual,
        query: new URLSearchParams(),
      });

      if (actual[key] !== String(rendered)) {
        return false;
      }
    }

    return true;
  }

  private matchesQuery(
    expected: Record<string, unknown> | undefined,
    actual: URLSearchParams,
  ) {
    if (!expected) {
      return true;
    }

    for (const [key, value] of Object.entries(expected)) {
      const rendered = this.interpolateValue(value, {
        method: "",
        pathname: "",
        params: {},
        query: actual,
      });

      if (actual.get(key) !== String(rendered)) {
        return false;
      }
    }

    return true;
  }

  private interpolateValue(
    value: unknown,
    ctx: Parameters<Handler>[1],
  ): unknown {
    if (isString(value)) {
      return this.interpolateString(value, ctx);
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.interpolateValue(item, ctx));
    }

    if (isObject(value)) {
      return this.interpolateObject(value as Record<string, unknown>, ctx);
    }

    return value;
  }

  private interpolateHeaders(
    record: Record<string, string>,
    ctx: Parameters<Handler>[1],
  ) {
    const result: Record<string, string> = {};

    for (const [key, value] of Object.entries(record)) {
      result[key] = String(this.interpolateValue(value, ctx));
    }

    return result;
  }

  private interpolateString(input: string, ctx: Parameters<Handler>[1]) {
    return input.replace(
      /\{\{\s*([^}]+?)\s*\}\}/g,
      (_match, expression: string) => {
        const value = this.resolveExpression(expression, ctx);
        return value === undefined || value === null ? "" : String(value);
      },
    );
  }

  private resolveExpression(expression: string, ctx: Parameters<Handler>[1]) {
    const [source, key] = expression.split(".");

    if (source === "params") {
      return ctx.params[key ?? ""];
    }

    if (source === "query") {
      return ctx.query.get(key ?? "");
    }

    if (source === "pathname") {
      return ctx.pathname;
    }

    if (source === "method") {
      return ctx.method;
    }

    return undefined;
  }

  private interpolateObject(
    record: Record<string, unknown>,
    ctx: Parameters<Handler>[1],
  ) {
    const result: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(record)) {
      result[key] = this.interpolateValue(value, ctx);
    }

    return result;
  }

  private withContentType(
    headers: Record<string, string>,
    contentType?: string,
    fallback?: string,
  ) {
    const nextHeaders = { ...headers };
    const hasContentType = Object.keys(nextHeaders).some(
      (key) => key.toLowerCase() === "content-type",
    );

    if (!hasContentType) {
      nextHeaders["Content-Type"] =
        contentType ?? fallback ?? "application/json;charset=utf-8";
    }

    return nextHeaders;
  }
}
