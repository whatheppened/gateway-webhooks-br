import { describe, expect, it } from "vitest";
import { getGateway } from "../src/index.js";

const xpag = getGateway("xpag")!;
const base = { type: "cashin", external_id: "pedido-123", transaction_id: "pr_abc", e2e: "E000", amount: 123.45, fee: 1.2, currency: "BRL", method: "PIX", updated_at: "2026-11-12 17:10:00", provider: "XPag" };

describe("XPag (webhook de cobrança)", () => {
  it("cobrança confirmada vira venda aprovada em centavos, no horário de Brasília", () => {
    const s = xpag.parse({ ...base, status: "confirmed" }, new Date())!;
    expect(s).toMatchObject({ gateway: "xpag", externalId: "pedido-123", status: "APROVADA", amountCents: 12345, currency: "BRL", paymentMethod: "PIX" });
    expect(s.occurredAt.toISOString()).toBe("2026-11-12T20:10:00.000Z");
  });

  it("disputa MED vira chargeback; encerrada a favor do vendedor volta a aprovada", () => {
    expect(xpag.parse({ ...base, status: "med" })?.status).toBe("CHARGEBACK");
    expect(xpag.parse({ ...base, status: "med_closed", med: { result: "merchant" } })?.status).toBe("APROVADA");
    expect(xpag.parse({ ...base, status: "med_closed", med: { result: "payer" } })?.status).toBe("CHARGEBACK");
  });

  it("saque e status desconhecido são ignorados", () => {
    expect(xpag.parse({ ...base, type: "cashout", status: "completed" })).toBeNull();
    expect(xpag.parse({ ...base, status: "failed" })).toBeNull();
  });
});
