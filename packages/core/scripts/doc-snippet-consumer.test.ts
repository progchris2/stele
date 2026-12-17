import { describe, expect, it } from "vitest";
import { createDocSnippetConsumers, httpSnippetFixture, readLiteralSnippet, testSnippetFixture } from "./doc-snippet-consumer";

const document = (http = httpSnippetFixture, testing = testSnippetFixture) =>
  `### Erreurs HTTP\n\n\`\`\`ts\n${http}\n\`\`\`\n\n### Tests en mémoire\n\n\`\`\`ts\n${testing}\n\`\`\`\n`;

describe("literal README consumers", () => {
  it("preserves the literal source for compilation and safe runtime checks", () => {
    const sources = createDocSnippetConsumers(document());
    expect(sources["doc-http-compile.ts"]).toBe(httpSnippetFixture);
    expect(sources["doc-http-runtime.ts"]).toContain(httpSnippetFixture.slice(httpSnippetFixture.indexOf("\n") + 1));
    expect(sources["doc-testing.ts"]).toContain(testSnippetFixture);
  });
  it("rejects the old nonexistent HttpError import rather than silently rewriting it", () => {
    expect(() => createDocSnippetConsumers(document(httpSnippetFixture.replaceAll("HttpException", "HttpError")))).toThrow("HttpError is not exported");
  });
  it("does not execute arbitrary documentation code", () => {
    expect(() => createDocSnippetConsumers(document(`${httpSnippetFixture}\nprocess.exit(0);`))).toThrow("differs");
    expect(() => createDocSnippetConsumers(document(httpSnippetFixture, `${testSnippetFixture}\nprocess.exit(0);`))).toThrow("differs");
  });
  it("requires an unambiguous section and fence", () => {
    expect(() => readLiteralSnippet("", "Erreurs HTTP")).toThrow("exactly one README section");
    expect(() => readLiteralSnippet(document() + document(), "Erreurs HTTP")).toThrow("exactly one README section");
    expect(() => readLiteralSnippet("### Erreurs HTTP\n", "Erreurs HTTP")).toThrow("exactly one TypeScript fence");
  });
});
