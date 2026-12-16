import { describe, expect, it } from "vitest";
import { verifyMockCard } from "@/lib/payments/mockCheckout";

const NOW = new Date("2026-12-16T12:00:00Z");
const GOOD = { expiry: "12/30", cvc: "123" };

describe("verifyMockCard", () => {
  it.each(["4242 0042 4242 4242", "4242-0042-4242-4242", "4242004242424242"])(
    "accepts the test card as %s",
    (cardNumber) => {
      expect(verifyMockCard({ cardNumber, ...GOOD }, NOW)).toEqual({ ok: true });
    },
  );

  it("declines a valid Luhn card that is not the test card with 402 CARD_DECLINED", () => {
    const result = verifyMockCard({ cardNumber: "4242 4242 4242 4242", ...GOOD }, NOW);
    expect(result).toMatchObject({ ok: false, status: 402, code: "CARD_DECLINED" });
  });

  it("rejects malformed input with 400 INVALID_PAYMENT_DETAILS", () => {
    const bad = [
      { cardNumber: "4242 0042 4242 4243", ...GOOD }, // fails Luhn
      { cardNumber: "abcd", ...GOOD },
      { cardNumber: "4242004242424242", expiry: "12/20", cvc: "123" }, // past
      { cardNumber: "4242004242424242", expiry: "11/26", cvc: "123" }, // past month
      { cardNumber: "4242004242424242", expiry: "13/30", cvc: "123" }, // bad month
      { cardNumber: "4242004242424242", expiry: "1230", cvc: "123" },
      { cardNumber: "4242004242424242", expiry: "12/30", cvc: "12" },
      { cardNumber: "4242004242424242", expiry: "12/30", cvc: "1234" },
      { cardNumber: 4242004242424242, ...GOOD },
      { cardNumber: "4242004242424242", expiry: "12/30", cvc: undefined },
    ];
    for (const input of bad) {
      expect(verifyMockCard(input, NOW)).toMatchObject({
        ok: false,
        status: 400,
        code: "INVALID_PAYMENT_DETAILS",
      });
    }
  });

  it("accepts the current month as unexpired", () => {
    expect(verifyMockCard({ cardNumber: "4242004242424242", expiry: "12 / 26", cvc: "123" }, NOW)).toEqual({
      ok: true,
    });
  });

  it("never echoes submitted values in error strings", () => {
    const inputs = [
      { cardNumber: "4242 4242 4242 4242", expiry: "09/31", cvc: "987" },
      { cardNumber: "4242 0042 4242 4243", expiry: "09/31", cvc: "987" },
      { cardNumber: "4242004242424242", expiry: "09/19", cvc: "987" },
      { cardNumber: "4242004242424242", expiry: "09/31", cvc: "98" },
    ];
    for (const input of inputs) {
      const result = verifyMockCard(input, NOW);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error).not.toMatch(/\d{4}/);
      expect(result.error).not.toContain(input.cvc);
      expect(result.error).not.toContain(input.expiry);
    }
  });
});
