import { beforeEach, expect, it, vi } from "vitest";
import * as p from "@clack/prompts";
import { run } from "../src/cli";
import { scaffold } from "../src/scaffold";

vi.mock("@clack/prompts", () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  note: vi.fn(),
  multiselect: vi.fn(),
  select: vi.fn(async () => "bun"),
  isCancel: (value: unknown) => typeof value === "symbol",
  cancel: vi.fn(),
  spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
}));
vi.mock("../src/scaffold", () => ({ scaffold: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
});

it("offers optional packages before installing and allows an empty selection", async () => {
  vi.mocked(p.multiselect).mockResolvedValueOnce([]);
  await run(["demo", "--template", "base", "--no-install"]);
  expect(p.multiselect).toHaveBeenCalledWith(
    expect.objectContaining({ required: false }),
  );
  expect(
    vi
      .mocked(p.multiselect)
      .mock.calls[0]![0].options.map((option) => option.label),
  ).toEqual(["stele-database", "stele-orm", "stele-mongodb", "stele-view"]);
  expect(scaffold).toHaveBeenCalledWith(
    expect.objectContaining({ extensions: [], install: false }),
  );
});

it("omits bundled View on the web templates and forwards a mixed selection", async () => {
  vi.mocked(p.multiselect).mockResolvedValueOnce(["orm", "mongodb"]);
  await run(["demo", "--template", "twig", "--install"]);
  expect(
    vi
      .mocked(p.multiselect)
      .mock.calls[0]![0].options.map((option) => option.value),
  ).toEqual(["database", "orm", "mongodb"]);
  expect(scaffold).toHaveBeenCalledWith(
    expect.objectContaining({ extensions: ["orm", "mongodb"], install: true }),
  );
});

it("skips the new prompt for a complete command or explicit choices", async () => {
  await run([
    "demo",
    "--template",
    "module",
    "--package-manager",
    "pnpm",
    "--no-install",
  ]);
  expect(scaffold).toHaveBeenCalledWith(
    expect.objectContaining({ extensions: [], pkgManager: "pnpm" }),
  );
  await run(["demo", "--template", "base", "--with", "orm,view", "--install"]);
  expect(scaffold).toHaveBeenLastCalledWith(
    expect.objectContaining({ extensions: ["orm", "view"] }),
  );
  expect(p.multiselect).not.toHaveBeenCalled();
});

it("cancels before scaffolding when selection is interrupted", async () => {
  vi.mocked(p.multiselect).mockResolvedValueOnce(Symbol("cancel"));
  const exit = vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("cancelled");
  });
  try {
    await expect(
      run(["demo", "--template", "base", "--install"]),
    ).rejects.toThrow("cancelled");
    expect(exit).toHaveBeenCalledWith(0);
    expect(scaffold).not.toHaveBeenCalled();
  } finally {
    exit.mockRestore();
  }
});

it("offers the hexagonal API and all optional packages", async () => {
  vi.mocked(p.select).mockResolvedValueOnce("hexagonal");
  vi.mocked(p.multiselect).mockResolvedValueOnce(["view", "orm"]);
  await run(["demo", "--package-manager", "bun", "--no-install"]);
  expect(vi.mocked(p.select).mock.calls[0]![0].options).toContainEqual(
    expect.objectContaining({ value: "hexagonal" }),
  );
  expect(
    vi
      .mocked(p.multiselect)
      .mock.calls[0]![0].options.map((option) => option.value),
  ).toEqual(["database", "orm", "mongodb", "view"]);
  expect(scaffold).toHaveBeenCalledWith(
    expect.objectContaining({
      template: "hexagonal",
      extensions: ["view", "orm"],
    }),
  );
});
