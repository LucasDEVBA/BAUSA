import { describe, expect, it } from "vitest";

import { variantesTelefone } from "./telefone";

describe("variantesTelefone", () => {
  it("should include the spelling without the 9th digit that Z-API mirrors for BR mobiles", () => {
    const v = variantesTelefone("71999998888");
    expect(v).toEqual(expect.arrayContaining(["5571999998888", "557199998888", "71999998888", "7199998888"]));
  });

  it("should include the 9th digit when the form has the old 8-digit spelling", () => {
    expect(variantesTelefone("557199998888")).toEqual(expect.arrayContaining(["5571999998888", "557199998888"]));
  });

  it("should ignore formatting characters", () => {
    expect(variantesTelefone("+55 (71) 99999-8888")).toContain("5571999998888");
  });

  it("should keep international numbers as typed, without inventing BR variants", () => {
    expect(variantesTelefone("+1 (305) 555-0100")).toEqual(["13055550100"]);
  });

  it("should not match numbers without area code or empty values", () => {
    expect(variantesTelefone("99998888", null, undefined, "")).toEqual([]);
  });

  it("should merge both phones without duplicates", () => {
    const v = variantesTelefone("71999998888", "5571999998888");
    expect(new Set(v).size).toBe(v.length);
  });
});
