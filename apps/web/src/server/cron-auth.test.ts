import { describe, expect, it } from "vitest";
import { isCronAuthorized } from "./cron-auth";

describe("isCronAuthorized", () => {
  it("acepta el Bearer correcto", () => {
    expect(isCronAuthorized("Bearer s3creto", "s3creto")).toBe(true);
  });

  it("rechaza encabezados ausentes, incorrectos o sin secreto configurado", () => {
    expect(isCronAuthorized(null, "s3creto")).toBe(false);
    expect(isCronAuthorized("Bearer otro", "s3creto")).toBe(false);
    expect(isCronAuthorized("s3creto", "s3creto")).toBe(false);
    expect(isCronAuthorized("Bearer ", "")).toBe(false);
    expect(isCronAuthorized("Bearer s3creto", undefined)).toBe(false);
  });
});
