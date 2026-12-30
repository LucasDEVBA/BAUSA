import { describe, expect, it } from "vitest";

import { destinoDoCadastro, normalizarDestinoWhatsApp, variantesTelefone } from "./telefone";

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

  it("should keep foreign numbers even when the + is not the first character", () => {
    expect(e164("+1 (305) 555-0100")).toBe("+13055550100");
    expect(e164("00351 912 345 678")).toBe("+351912345678");
    expect(e164("(+34) 612 345 678")).toBe("+34612345678");
    expect(e164("(+47) 9123 4567")).toBe("+4791234567");
    expect(e164("\u202A+351 912 345 678\u202C")).toBe("+351912345678");
    // 56 (Chile) e 57 não são DDD: sem ambiguidade.
    expect(e164("+56 9 1234 5678")).toBe("+56912345678");
  });

  it("should ask instead of picking a country when +DDD 9… fits both, and accept 00 as the answer", () => {
    for (const n of ["+51 999 998 888", "(+51) 999 998 888", "+71 99999-8888", "+66 91234 5678", "\u202A+51 999 998 888"]) {
      const r = normalizarDestinoWhatsApp(n);
      expect(r, n).toMatchObject({ ok: false, erro: expect.stringMatching(/Pergunte à pessoa/) });
    }
    expect(e164("0051 999 998 888")).toBe("+51999998888");
    expect(e164("+55 71 99999-8888")).toBe("+5571999998888");
  });

  it("should refuse instead of guessing when the number is incomplete or invalid", () => {
    // Sem DDD, EUA sem +, +55 sem DDD, EUA 3-3-4, celular sem o 9, DDD inexistente, grupo, curto, longo.
    for (const n of [
      "99999-8888", "13055550100", "+55 99999-8888", "(+55) 99999-8888", "0055 99999-8888", "(617) 555-0123", "212-345-6789",
      "(71) 8888-9999", "(20) 99999-8888", "120363@g.us", "+123", "+1234567890123456", "71 99999-8888 / 71 98888-7777", "",
    ]) {
      expect(e164(n), n).toBeNull();
    }
  });

  it("should accept the old spelling without the 9th digit only when 55 was written", () => {
    expect(e164("+55 71 8888-9999")).toBe("+557188889999");
  });
});

describe("destinoDoCadastro", () => {
  const e164 = (n: string, pais: string | null) => {
    const r = destinoDoCadastro(n, pais);
    return r.ok ? r.e164 : null;
  };

  it("should use the declared country to settle +DDD without 55, like the Cloud Function does", () => {
    expect(e164("+28999711222", "BR")).toBe("+5528999711222");
    expect(e164("+28999711222", null)).toBe("+5528999711222");
    expect(e164("+51999998888", "PE")).toBe("+51999998888");
    expect(e164("+5571999998888", "BR")).toBe("+5571999998888");
    expect(e164("(71) 99999-8888", "BR")).toBe("+5571999998888");
  });

  it("should refuse a broken number on file", () => {
    for (const n of ["+31", "123", "99999-8888"]) expect(e164(n, "BR"), n).toBeNull();
  });
});
