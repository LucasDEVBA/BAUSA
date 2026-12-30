import { describe, expect, it } from "vitest";

import { normalizarDestinoWhatsApp, variantesTelefone } from "./telefone";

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

describe("normalizarDestinoWhatsApp", () => {
  const e164 = (n: string) => {
    const r = normalizarDestinoWhatsApp(n);
    return r.ok ? r.e164 : null;
  };

  it("should turn every common BR spelling into the same E.164 number", () => {
    for (const n of ["71999998888", "(71) 99999-8888", "071 99999-8888", "5571999998888", "+55 71 99999-8888", "0055 71 99999-8888"]) {
      expect(e164(n), n).toBe("+5571999998888");
    }
    expect(e164("(71) 3333-4444")).toBe("+557133334444");
  });

  it("should keep foreign numbers written with + or 00", () => {
    expect(e164("+1 (305) 555-0100")).toBe("+13055550100");
    expect(e164("00351 912 345 678")).toBe("+351912345678");
    expect(e164("+51 912 345 678")).toBe("+51912345678");
  });

  it("should refuse instead of guessing when the number is incomplete or ambiguous", () => {
    // Sem DDD, EUA sem +, BR com + e sem 55, +55 sem DDD, grupo, curto e longo demais.
    for (const n of ["99999-8888", "13055550100", "+71 99999-8888", "+55 99999-8888", "120363@g.us", "+123", "+1234567890123456", ""]) {
      expect(e164(n), n).toBeNull();
    }
  });
});
