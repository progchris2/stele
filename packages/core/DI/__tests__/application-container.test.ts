import { describe, expect, it } from "vitest";
import { createApplicationContainer } from "../application-container";
import { Container } from "../container";

describe("Feature: createApplicationContainer", () => {
  it("createApplicationContainer is defined", () => {
    expect(createApplicationContainer).toBeDefined();
  });

  it("createApplicationContainer return the intance of Container", () => {
    const container = createApplicationContainer();
    expect(container).toBeInstanceOf(Container);
  })
});