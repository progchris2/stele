import { describe, expect, test } from "vitest";
import { HttpException } from '../http.exception';

describe("Feature: HttpException", () => {
  test("HttpException is defined", () => {
    expect(HttpException).toBeDefined()
  });
})