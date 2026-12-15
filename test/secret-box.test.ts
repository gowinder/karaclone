// LLM API keys at rest: AES-GCM with a PBKDF2-derived key. The derivation is CPU-heavy,
// so it must run once per secret, not once per decrypt.
import { describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret } from "../src/auth/secret-box";

describe("secret-box", () => {
  it("round-trips, rejects a wrong secret, and derives each key only once", async () => {
    const spy = vi.spyOn(crypto.subtle, "deriveKey");
    try {
      const secret = "sb-test-" + crypto.randomUUID();
      const enc = await encryptSecret("gsk_example_key", secret);
      expect(enc).toMatch(/^v1:[0-9a-f]{24}:[0-9a-f]+$/);
      for (let i = 0; i < 5; i++) expect(await decryptSecret(enc, secret)).toBe("gsk_example_key");
      expect(spy.mock.calls.filter((c) => (c[0] as Pbkdf2Params).salt !== undefined)).toHaveLength(1);
      await expect(decryptSecret(enc, secret + "-other")).rejects.toThrow();
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
});
