/**
 * SignalSpec — Mock (test-mode) checkout card verification.
 *
 * Pure and deterministic: no I/O, no persistence, no payment processor. Only the
 * synthetic SignalSpec test card unlocks the paid Vertex AI entitlement. Error
 * messages never echo the submitted values.
 */

/** Synthetic Luhn-valid test card; server-only so it never ships in the client bundle. */
const TEST_CARD_NUMBER = "4242004242424242";

export type MockCardResult =
  | { ok: true }
  | {
      ok: false;
      status: 400 | 402;
      code: "INVALID_PAYMENT_DETAILS" | "CARD_DECLINED";
      error: string;
    };

const EXPIRY_REGEX = /^(0[1-9]|1[0-2])\s*\/\s*(\d{2})$/;

function invalid(error: string): MockCardResult {
  return { ok: false, status: 400, code: "INVALID_PAYMENT_DETAILS", error };
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function verifyMockCard(
  input: { cardNumber: unknown; expiry: unknown; cvc: unknown },
  now: Date = new Date(),
): MockCardResult {
  if (
    typeof input.cardNumber !== "string" ||
    typeof input.expiry !== "string" ||
    typeof input.cvc !== "string"
  ) {
    return invalid("Card number, expiry, and CVC are required.");
  }

  const number = input.cardNumber.replace(/[\s-]/g, "");
  if (!/^\d{12,19}$/.test(number) || !passesLuhn(number)) {
    return invalid("Enter a valid card number.");
  }

  const expiryMatch = EXPIRY_REGEX.exec(input.expiry.trim());
  if (!expiryMatch) {
    return invalid("Enter the expiry as MM/YY.");
  }
  const month = Number(expiryMatch[1]);
  const year = 2000 + Number(expiryMatch[2]);
  // Valid through the last instant of the expiry month.
  if (new Date(year, month, 1).getTime() <= now.getTime()) {
    return invalid("This card has expired.");
  }

  if (!/^\d{3}$/.test(input.cvc.trim())) {
    return invalid("Enter the 3-digit CVC.");
  }

  if (number !== TEST_CARD_NUMBER) {
    return {
      ok: false,
      status: 402,
      code: "CARD_DECLINED",
      error:
        "Card declined. This is a test-mode checkout and only the SignalSpec test card is accepted.",
    };
  }

  return { ok: true };
}
