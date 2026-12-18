import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Service } from "stele-core";
import {
  createArrayLoader,
  createEnvironment,
  createFilter,
  type Engine,
} from "../runtime/twing.cjs";

/** A class is the extension point. Templates receive data, never the service. */
export abstract class TwigFilter {
  declare private filterBrand: void;
  abstract readonly name: string;
  abstract apply(value: unknown): unknown;
}

export abstract class ViewComponent {
  declare private componentBrand: void;
  abstract readonly template: string;
  abstract data(): Record<string, unknown> | Promise<Record<string, unknown>>;
}

export interface ViewOptions {
  readonly directory?: string;
  readonly filters?: readonly TwigFilter[];
  readonly reload?: boolean;
  readonly strict?: boolean;
}

class TemplateCache {
  private readonly trees = new Map<string, unknown>();
  async getTimestamp(key: string) {
    return this.trees.has(key) ? 1 : 0;
  }
  async load(key: string) {
    return this.trees.get(key) ?? null;
  }
  async write(key: string, tree: unknown) {
    this.trees.set(key, tree);
  }
}

/**
 * Each snapshot has a new loader and AST cache. A render including its layouts
 * and embedded blocks can never cross two snapshots or read a path from disk.
 */
export class View extends Service {
  private snapshot: Promise<Engine> | undefined;
  constructor(private readonly options: ViewOptions = {}) {
    super();
  }

  override async start() {
    await this.ready();
  }
  override async stop() {
    this.snapshot = undefined;
  }

  async reload() {
    const next = await this.compile();
    this.snapshot = Promise.resolve(next);
  }

  private ready() {
    return (this.snapshot ??= this.compile().catch((error) => {
      this.snapshot = undefined;
      throw error;
    }));
  }

  private async compile() {
    const files: Record<string, string> = Object.create(null);
    const root = resolve(this.options.directory ?? "views");
    await this.collect(root, "", files);
    const engine = createEnvironment(createArrayLoader(files), {
      autoEscapingStrategy: "html",
      cache: new TemplateCache(),
    });
    for (const filter of this.options.filters ?? []) {
      if (
        !(filter instanceof TwigFilter) ||
        !/^[a-zA-Z_]\w*$/.test(filter.name) ||
        ["raw", "escape", "e"].includes(filter.name)
      )
        throw new TypeError("Invalid TwigFilter");
      engine.addFilter(
        createFilter(filter.name, async (_, input) => filter.apply(input), []),
      );
    }
    for (const name of Object.keys(files)) {
      try {
        await engine.loadTemplate(name);
      } catch (error) {
        throw new Error("Cannot compile " + name + ": " + String(error), {
          cause: error,
        });
      }
    }
    return engine;
  }

  private async collect(
    root: string,
    prefix: string,
    files: Record<string, string>,
  ) {
    for (const entry of await readdir(join(root, prefix), {
      withFileTypes: true,
    })) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const name = prefix + entry.name;
      if (entry.isDirectory()) await this.collect(root, name + "/", files);
      else if (entry.isFile() && name.endsWith(".twig"))
        files[name] = await readFile(join(root, name), "utf8");
    }
  }

  async html(
    template: string | ViewComponent,
    data: Record<string, unknown> = {},
  ) {
    if (template instanceof ViewComponent) {
      data = await template.data();
      template = template.template;
    }
    if (
      typeof template !== "string" ||
      !/^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/.test(template)
    )
      throw new TypeError("Invalid template name");
    const name = template.endsWith(".twig") ? template : template + ".twig";
    const engine = await (this.options.reload ? this.compile() : this.ready());
    return engine.render(name, data, { strict: this.options.strict ?? true });
  }

  async render(
    template: string | ViewComponent,
    data: Record<string, unknown> = {},
    init: ResponseInit = {},
  ) {
    const headers = new Headers(init.headers);
    headers.set("Content-Type", "text/html; charset=utf-8");
    return new Response(await this.html(template, data), { ...init, headers });
  }
}
