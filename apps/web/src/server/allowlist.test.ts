import { describe, expect, it } from "vitest";
import { isEmailAllowed, parseAllowedEmails } from "./allowlist";

describe("AUTH_ALLOWED_EMAILS", () => {
  it("permite cualquier correo cuando la lista está vacía", () => {
    expect(isEmailAllowed("alguien@gmail.com", parseAllowedEmails(""))).toBe(true);
    expect(isEmailAllowed("alguien@gmail.com", parseAllowedEmails(undefined))).toBe(true);
  });

  it("compara sin importar mayúsculas ni espacios", () => {
    const allowed = parseAllowedEmails(" Camilo@Gmail.com , otra@correo.co ");
    expect(isEmailAllowed("camilo@gmail.COM", allowed)).toBe(true);
    expect(isEmailAllowed("otra@correo.co", allowed)).toBe(true);
  });

  it("rechaza correos fuera de la lista", () => {
    const allowed = parseAllowedEmails("camilo@gmail.com");
    expect(isEmailAllowed("intruso@gmail.com", allowed)).toBe(false);
    expect(isEmailAllowed("camilo@gmail.com.evil.io", allowed)).toBe(false);
  });
});
