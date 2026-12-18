/** Narrow interface of the packaged Twing runtime. */
export interface Engine {
  loadTemplate(name: string): Promise<unknown>;
  addFilter(filter: unknown): void;
  render(
    name: string,
    data: object,
    options: { strict: boolean },
  ): Promise<string>;
}
export function createArrayLoader(files: Record<string, string>): unknown;
export function createEnvironment(
  loader: unknown,
  options: {
    autoEscapingStrategy: "html";
    cache: {
      load(key: string): Promise<unknown>;
      write(key: string, value: unknown): Promise<void>;
      getTimestamp(key: string): Promise<number>;
    };
  },
): Engine;
export function createFilter(
  name: string,
  fn: (context: unknown, value: unknown) => Promise<unknown>,
  args: [],
): unknown;
