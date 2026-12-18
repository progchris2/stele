import { readFile, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";
import { HttpException, Service } from "stele-core";

type Chunk = {
  file: string;
  imports?: string[];
  css?: string[];
  assets?: string[];
};
type Manifest = Record<string, Chunk>;
export interface Assets {
  readonly script: string;
  readonly styles?: readonly string[];
  readonly version?: string;
}

/** Serve only public files declared by Vite. Never expose the source tree. */
export class Vite extends Service {
  private manifest: Manifest = Object.create(null);
  private readonly paths = new Map<string, string>();
  private version = "";
  constructor(private readonly directory = "dist") {
    super();
  }

  /** A watched Vite build may swap hashes while the server is running. */
  async assets(name: string) {
    if (process.env.NODE_ENV === "development") await this.start();
    return this.entry(name);
  }

  override async start() {
    const root = await realpath(this.directory);
    const raw = await readFile(resolve(root, ".vite/manifest.json"), "utf8");
    const version = createHash("sha256").update(raw).digest("hex");
    if (version === this.version) return;
    const manifest: Manifest = JSON.parse(raw);
    const paths = new Map<string, string>();
    for (const chunk of Object.values(manifest)) {
      for (const file of [
        chunk.file,
        ...(chunk.css ?? []),
        ...(chunk.assets ?? []),
      ]) {
        if (
          typeof file !== "string" ||
          !/^assets\/[\w.-]+(\/[\w.-]+)*$/.test(file) ||
          file.split("/").some((part) => part.startsWith("."))
        )
          throw new Error("Invalid Vite asset");
        const path = await realpath(resolve(root, file));
        if (!path.startsWith(root + sep))
          throw new Error("Vite asset outside build");
        paths.set("/" + file, path);
      }
    }
    this.manifest = manifest;
    this.paths.clear();
    for (const [url, path] of paths) this.paths.set(url, path);
    this.version = version;
  }

  entry(name: string): Assets {
    const styles = new Set<string>();
    const visited = new Set<string>();
    const pending = [name];
    while (pending.length) {
      const key = pending.shift()!;
      if (visited.has(key)) continue;
      visited.add(key);
      if (!Object.hasOwn(this.manifest, key))
        throw new Error("Missing Vite chunk " + key);
      const chunk = this.manifest[key]!;
      for (const css of chunk.css ?? []) styles.add("/" + css);
      pending.push(...(chunk.imports ?? []));
    }
    return {
      script: "/" + this.manifest[name]!.file,
      styles: [...styles],
      version: this.version,
    };
  }

  serve(pathname: string) {
    const path = this.paths.get(pathname);
    if (!path) throw HttpException.notFound();
    return new Response(Bun.file(path), {
      headers: { "Cache-Control": "public, max-age=0, must-revalidate" },
    });
  }
}
