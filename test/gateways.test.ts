import { describe, expect, it } from "vitest";
import { GATEWAYS, getGateway } from "../src/index.js";

const NOW = new Date("2026-11-12T12:00:00Z");
const parse = (slug: string, body: unknown) => getGateway(slug)!.parse(body, NOW);

describe("lista de plataformas de venda", () => {
  it("tem as sete principais, na ordem do painel", () => {
    expect(GATEWAYS.map((g) => g.slug).slice(0, 7)).toEqual(["ticto", "hubla", "hotmart", "kirvano", "cakto", "kiwify", "perfectpay"]);
  });
});

describe("Ticto", () => {
  const body = (o: Record<string, unknown> = {}) => ({
    status: "authorized", status_date: "2024-05-20 14:49:14", payment_method: "credit_card",
    tracking: { utm_source: "FB", utm_medium: "120000000000002", utm_campaign: "120000000000001", utm_content: "120000000000003", utm_term: "Não Informado", src: "Não Informado", sck: "Não Informado" },
    order: { id: 710, hash: "TOCE0E1122005PDB10HZ", paid_amount: 19790, order_date: "2024-05-20 14:49:06" },
    item: { product_name: "Curso X" }, customer: { email: "a@b.com", phone: { ddi: "55", ddd: "11", number: "988887777" } }, ...o,
  });
  it("lê venda aprovada: valor em centavos, UTM sem 'Não Informado' e horário de Brasília", () => {
    const s = parse("ticto", body())!;
    expect(s).toMatchObject({ gateway: "ticto", externalId: "TOCE0E1122005PDB10HZ", status: "APROVADA", amountCents: 19790, product: "Curso X", paymentMethod: "CARTAO" });
    expect(s.utm).toMatchObject({ source: "FB", medium: "120000000000002", campaign: "120000000000001", content: "120000000000003", term: null, src: null });
    expect(s.occurredAt.toISOString()).toBe("2024-05-20T17:49:14.000Z");
    expect(s.buyer).toEqual({ email: "a@b.com", phone: "5511988887777" });
  });
  it("mapeia reembolso, chargeback, pix gerado e ignora carrinho abandonado", () => {
    expect(parse("ticto", body({ status: "refunded" }))!.status).toBe("REEMBOLSADA");
    expect(parse("ticto", body({ status: "chargeback" }))!.status).toBe("CHARGEBACK");
    expect(parse("ticto", body({ status: "pix_created", payment_method: "pix" }))).toMatchObject({ status: "PENDENTE", paymentMethod: "PIX" });
    expect(parse("ticto", body({ status: "abandoned_cart" }))).toBeNull();
  });
});

describe("Hubla", () => {
  const body = (type: string, invoice: Record<string, unknown> = {}) => ({
    type, version: "2.0.0",
    event: {
      product: { id: "p1", name: "Imersão" },
      invoice: {
        id: "inv-1", status: "paid", paymentMethod: "pix", currency: "BRL", parentInvoiceId: null,
        amount: { totalCents: 49700, total: 497 }, saleDate: "2026-11-10T10:00:00.000Z",
        statusAt: [{ status: "unpaid", when: "2026-11-10T10:00:00.000Z" }, { status: "paid", when: "2026-11-10T10:05:00.000Z" }],
        paymentSession: { utm: { source: "FB", medium: "123456", campaign: "654321", content: "777777", term: null }, src: "lista", sck: "vip" },
        ...invoice,
      },
      user: { email: "u@x.com", phone: "+5511999999999" },
    },
  });
  it("lê pagamento realizado com valor, UTM, src e horário do pagamento", () => {
    const s = parse("hubla", body("invoice.payment_succeeded"))!;
    expect(s).toMatchObject({ gateway: "hubla", externalId: "inv-1", status: "APROVADA", amountCents: 49700, product: "Imersão", kind: "FRONT", paymentMethod: "PIX" });
    expect(s.utm).toMatchObject({ source: "FB", medium: "123456", campaign: "654321", content: "777777", src: "lista" });
    expect(s.occurredAt.toISOString()).toBe("2026-11-10T10:05:00.000Z");
  });
  it("fatura filha (order bump), reembolso e eventos que não são venda", () => {
    expect(parse("hubla", body("invoice.payment_succeeded", { parentInvoiceId: "inv-0" }))!.kind).toBe("BUMP");
    expect(parse("hubla", body("invoice.refunded", { status: "refunded" }))!.status).toBe("REEMBOLSADA");
    expect(parse("hubla", body("invoice.status_updated", { status: "paid" }))!.status).toBe("APROVADA");
    expect(parse("hubla", body("customer.member_added"))).toBeNull();
  });
});

describe("Cakto", () => {
  const order = (o: Record<string, unknown> = {}) => ({
    id: "b3df956e", refId: "4852F91", status: "paid", offer_type: "main", amount: 97.5, baseAmount: 100, currency: "BRL", paymentMethod: "pix",
    product: { name: "Mentoria" }, customer: { email: "c@x.com", phone: "5511977776666" },
    utm_source: "FB", utm_medium: "123456", utm_campaign: "654321", utm_content: "777777", utm_term: null, sck: "s1", paidAt: "2026-11-10T10:05:00Z", createdAt: "2026-11-10T10:00:00Z", ...o,
  });
  it("lê compra aprovada: valor em reais, UTM e tipo da oferta", () => {
    const s = parse("cakto", { secret: "x", event: "purchase_approved", data: order() })!;
    expect(s).toMatchObject({ gateway: "cakto", externalId: "b3df956e", status: "APROVADA", amountCents: 9750, kind: "FRONT", product: "Mentoria", paymentMethod: "PIX" });
    expect(s.utm).toMatchObject({ source: "FB", medium: "123456", campaign: "654321", content: "777777", src: "s1" });
  });
  it("V2 manda lista: principal e order bump viram duas vendas", () => {
    const many = getGateway("cakto")!.parseMany!({ secret: "x", event: "purchase_approved", data: [order(), order({ id: "bump-1", offer_type: "orderbump", amount: 27 })] }, NOW);
    expect(many.map((s) => [s.externalId, s.kind, s.amountCents])).toEqual([["b3df956e", "FRONT", 9750], ["bump-1", "BUMP", 2700]]);
  });
  it("reembolso, chargeback, pix gerado; ignora evento que não é venda", () => {
    expect(parse("cakto", { event: "refund", data: order({ status: "refunded" }) })!.status).toBe("REEMBOLSADA");
    expect(parse("cakto", { event: "chargeback", data: order() })!.status).toBe("CHARGEBACK");
    expect(parse("cakto", { event: "pix_gerado", data: order({ status: "waiting_payment" }) })!.status).toBe("PENDENTE");
    expect(parse("cakto", { event: "checkout_abandonment", data: order() })).toBeNull();
  });
});

describe("Perfect Pay", () => {
  const body = (o: Record<string, unknown> = {}) => ({
    token: "t", code: "PPCPM123456789", sale_amount: 197.9, currency_enum: 1, currency_enum_key: "BRL", payment_type_enum: 1, payment_type_enum_key: "credit_card", payment_format_enum: 1,
    sale_status_enum: 2, sale_status_enum_key: "approved", date_created: "2026-07-20 14:32:10", date_approved: "2026-07-20 14:32:15",
    product: { code: "PPPB0000", name: "Curso" }, customer: { email: "m@x.com", phone_formated_ddi: "+5511988887777" },
    metadata: { src: null, sck: "k1", utm_source: "FB", utm_medium: "123456", utm_campaign: "654321", utm_content: "777777", utm_term: null }, ...o,
  });
  it("lê venda aprovada: valor em reais, UTM em metadata e horário de Brasília", () => {
    const s = parse("perfectpay", body())!;
    expect(s).toMatchObject({ gateway: "perfectpay", externalId: "PPCPM123456789", status: "APROVADA", amountCents: 19790, kind: "FRONT", product: "Curso", paymentMethod: "CARTAO", currency: "BRL" });
    expect(s.utm).toMatchObject({ source: "FB", medium: "123456", campaign: "654321", content: "777777", src: "k1" });
    expect(s.occurredAt.toISOString()).toBe("2026-07-20T17:32:15.000Z");
  });
  it("status e formato do checkout", () => {
    expect(parse("perfectpay", body({ sale_status_enum: 7 }))!.status).toBe("REEMBOLSADA");
    expect(parse("perfectpay", body({ sale_status_enum: 9 }))!.status).toBe("CHARGEBACK");
    expect(parse("perfectpay", body({ sale_status_enum: 1, payment_type_enum_key: "billet" }))).toMatchObject({ status: "PENDENTE", paymentMethod: "BOLETO" });
    expect(parse("perfectpay", body({ payment_format_enum: 2 }))!.kind).toBe("BUMP");
    expect(parse("perfectpay", body({ sale_status_enum: 12 }))).toBeNull();
  });
});

describe("Kirvano", () => {
  const body = (o: Record<string, unknown> = {}) => ({
    event: "SALE_APPROVED", sale_id: "D2RP8RQ7", checkout_id: "Q8J1N6K3", payment_method: "PIX", total_price: "R$ 1.169,80", status: "APPROVED",
    customer: { email: "k@x.com", phone_number: "5511999999999" }, products: [{ name: "Método", price: "R$ 1.169,80" }],
    utm: { utm_source: "FB", utm_medium: "123456", utm_campaign: "654321", utm_content: "777777" }, ...o,
  });
  it("lê venda aprovada: valor em texto 'R$ 1.169,80' e UTM", () => {
    const s = parse("kirvano", body())!;
    expect(s).toMatchObject({ gateway: "kirvano", externalId: "D2RP8RQ7", status: "APROVADA", amountCents: 116980, product: "Método", paymentMethod: "PIX" });
    expect(s.utm).toMatchObject({ source: "FB", medium: "123456", campaign: "654321", content: "777777" });
  });
  it("boleto/pix gerado fica pendente; reembolso e chargeback; ignora carrinho abandonado", () => {
    expect(parse("kirvano", body({ event: "BANK_SLIP_GENERATED", payment_method: "BANK_SLIP" }))).toMatchObject({ status: "PENDENTE", paymentMethod: "BOLETO" });
    expect(parse("kirvano", body({ event: "SALE_REFUNDED" }))!.status).toBe("REEMBOLSADA");
    expect(parse("kirvano", body({ event: "SALE_CHARGEBACK" }))!.status).toBe("CHARGEBACK");
    expect(parse("kirvano", body({ event: "ABANDONED_CART" }))).toBeNull();
  });
});
