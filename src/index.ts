// Leitores dos avisos (webhooks) dos gateways: cada um transforma o JSON da plataforma numa venda no formato do painel. Puro: sem banco e sem rede.
// Os formatos seguem a documentação pública de cada plataforma, mas as plataformas mudam campos: por isso cada leitor tenta os nomes mais comuns
// e devolve null (aviso ignorado) quando não acha o essencial (id da venda). Confirme cada gateway com uma venda de teste antes de confiar.

export type SaleStatus = "APROVADA" | "PENDENTE" | "REEMBOLSADA" | "CHARGEBACK" | "RECUSADA";
export type SaleKind = "FRONT" | "BUMP" | "UPSELL" | "DOWNSELL" | "OUTRO";

export type Utm = { source: string | null; medium: string | null; campaign: string | null; content: string | null; term: string | null; src: string | null };

export type NormalizedSale = {
  gateway: string;
  externalId: string;
  status: SaleStatus;
  kind: SaleKind;
  product: string | null;
  amountCents: number;
  currency: string;
  occurredAt: Date;
  utm: Utm;
  /** E-mail e telefone do comprador, só para virar hash na API de Conversões da Meta. Nunca são guardados em texto. */
  buyer?: { email: string | null; phone: string | null };
  /** Forma de pagamento (cartão, Pix, boleto) quando o gateway informa. */
  paymentMethod?: PaymentMethod | null;
  /** Taxa que a própria plataforma cobrou nesta venda (centavos), lida do aviso. Sem ela, vale o percentual de Custos e taxas. */
  feeCents?: number | null;
};

export type PaymentMethod = "CARTAO" | "PIX" | "BOLETO" | "OUTRO";

/** Texto de forma de pagamento de cada gateway (credit_card, PIX, BILLET, boleto...) no padrão do painel. */
export function normalizePayment(v: string | null | undefined): PaymentMethod | null {
  const t = (v ?? "").toLowerCase();
  if (!t) return null;
  if (/pix/.test(t)) return "PIX";
  if (/(billet|boleto|bank_slip|slip)/.test(t)) return "BOLETO";
  if (/(card|cartao|cartão|credit|debit|visa|master)/.test(t)) return "CARTAO";
  return "OUTRO";
}

/** parseMany: plataformas que mandam vários pedidos numa entrega só (venda principal + order bump, por exemplo). */
export type Gateway = { slug: string; label: string; foreign: boolean; parse: (body: unknown, now?: Date) => NormalizedSale | null; parseMany?: (body: unknown, now?: Date) => NormalizedSale[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Valor no caminho "a.b.c" (ou null). */
export function at(o: unknown, path: string): unknown {
  let cur: unknown = o;
  for (const k of path.split(".")) {
    if (!isObj(cur)) return null;
    cur = cur[k];
  }
  return cur ?? null;
}

export function text(o: unknown, ...paths: string[]): string | null {
  for (const p of paths) {
    const v = at(o, p);
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 200);
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

/** "1.234,56", "1234.56", 1234.56 ou "R$ 12,00" em centavos (arredondado). Vazio ou lixo vira null. */
export function toCents(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) : null;
  if (typeof v !== "string") return null;
  let s = v.replace(/[^\d.,-]/g, "");
  if (!/\d/.test(s)) return null;
  const lastComma = s.lastIndexOf(","), lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

const toDate = (v: unknown, fallback: Date): Date => {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v > 1e12 ? v : v * 1000);
  if (typeof v === "string" && v.trim()) {
    const d = new Date(/^\d+$/.test(v) ? Number(v) * (v.length > 11 ? 1 : 1000) : v);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return fallback;
};

const cur = (v: string | null): string => (v && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : "BRL");

const NO_UTM: Utm = { source: null, medium: null, campaign: null, content: null, term: null, src: null };

const CODIGO_DO_VISITANTE = /[&|]?mdgid_[a-f0-9]{32}/g;

/** Junta os parâmetros de URL que o gateway repassou (utm_*, src, sck...) vindos de um objeto, de uma lista "a=b&c=d" ou do próprio JSON. */
export function utmFrom(...sources: unknown[]): Utm {
  const flat: Record<string, string> = {};
  const put = (k: string, bruto: unknown) => {
    const v = typeof bruto === "string" ? bruto.replace(CODIGO_DO_VISITANTE, "") : bruto; // o código do visitante não é origem
    if (typeof v === "string" && v.trim()) flat[k.toLowerCase()] = v.trim().slice(0, 200);
    else if (typeof v === "number") flat[k.toLowerCase()] = String(v);
  };
  for (const s of sources) {
    if (isObj(s)) for (const [k, v] of Object.entries(s)) put(k, v);
    else if (typeof s === "string" && s.includes("=")) {
      for (const part of s.replace(/^\?/, "").split("&")) {
        const i = part.indexOf("=");
        if (i > 0) {
          try {
            put(part.slice(0, i), decodeURIComponent(part.slice(i + 1).replace(/\+/g, " ")));
          } catch {
            /* parte torta: ignora */
          }
        }
      }
    }
  }
  const g = (...k: string[]) => k.map((x) => flat[x]).find(Boolean) ?? null;
  return { source: g("utm_source"), medium: g("utm_medium"), campaign: g("utm_campaign"), content: g("utm_content"), term: g("utm_term"), src: g("src", "sck") };
}

const lower = (s: string | null) => (s ?? "").toLowerCase();

const sale = (gateway: string, p: Omit<NormalizedSale, "gateway">): NormalizedSale | null => (p.externalId ? { gateway, ...p } : null);

// ---- Hotmart (webhook v2): { event, creation_date, data: { purchase: { transaction, status, price, order_date, offer }, product, buyer? }, ... }
const HOTMART_STATUS: Record<string, SaleStatus> = {
  approved: "APROVADA", complete: "APROVADA", completed: "APROVADA",
  waiting_payment: "PENDENTE", billet_printed: "PENDENTE", started: "PENDENTE", delayed: "PENDENTE", under_analysis: "PENDENTE",
  refunded: "REEMBOLSADA", partially_refunded: "REEMBOLSADA", canceled: "RECUSADA", cancelled: "RECUSADA", expired: "RECUSADA", no_funds: "RECUSADA", overdue: "RECUSADA",
  chargeback: "CHARGEBACK", protested: "CHARGEBACK",
};
const HOTMART_EVENT: Record<string, SaleStatus> = {
  PURCHASE_APPROVED: "APROVADA", PURCHASE_COMPLETE: "APROVADA", PURCHASE_BILLET_PRINTED: "PENDENTE", PURCHASE_WAITING_PAYMENT: "PENDENTE",
  PURCHASE_CANCELED: "RECUSADA", PURCHASE_EXPIRED: "RECUSADA", PURCHASE_DELAYED: "PENDENTE", PURCHASE_REFUNDED: "REEMBOLSADA", PURCHASE_PROTEST: "CHARGEBACK", PURCHASE_CHARGEBACK: "CHARGEBACK",
};

function parseHotmart(body: unknown, now = new Date()): NormalizedSale | null {
  const id = text(body, "data.purchase.transaction", "data.purchase.transaction_id", "transaction");
  const status = HOTMART_EVENT[text(body, "event") ?? ""] ?? HOTMART_STATUS[lower(text(body, "data.purchase.status", "status"))];
  if (!id || !status) return null;
  const isUpsell = at(body, "data.purchase.order_bump.is_order_bump") === true || /bump/i.test(text(body, "data.purchase.offer.code") ?? "");
  const amount = toCents(at(body, "data.purchase.price.value") ?? at(body, "data.purchase.full_price.value") ?? at(body, "data.purchase.price"));
  const origin = at(body, "data.purchase.origin");
  return sale("hotmart", {
    externalId: id,
    status,
    kind: isUpsell ? "BUMP" : "FRONT",
    product: text(body, "data.product.name"),
    amountCents: amount ?? 0,
    currency: cur(text(body, "data.purchase.price.currency_value", "data.purchase.price.currency_code", "data.purchase.currency_value")),
    occurredAt: toDate(at(body, "data.purchase.approved_date") ?? at(body, "data.purchase.order_date") ?? at(body, "creation_date"), now),
    // src/sck do Hotmart podem trazer "utm_x=..&utm_y=.." montado pelo anunciante
    utm: utmFrom(origin, text(body, "data.purchase.origin.sck"), text(body, "data.purchase.origin.src")),
    buyer: { email: text(body, "data.buyer.email"), phone: text(body, "data.buyer.checkout_phone", "data.buyer.phone") },
    paymentMethod: normalizePayment(text(body, "data.purchase.payment.type", "data.purchase.payment.method")),
  });
}

// ---- Kiwify: { order_id, order_status, payment_method, Product: { product_name }, Commissions: { charge_amount, currency, product_base_price }, TrackingParameters: { utm_*, src, sck }, created_at/approved_date }
const KIWIFY_STATUS: Record<string, SaleStatus> = { paid: "APROVADA", approved: "APROVADA", waiting_payment: "PENDENTE", pending: "PENDENTE", authorized: "PENDENTE", refused: "RECUSADA", refunded: "REEMBOLSADA", chargedback: "CHARGEBACK", chargeback: "CHARGEBACK" };

function parseKiwify(body: unknown, now = new Date()): NormalizedSale | null {
  const id = text(body, "order_id", "order_ref", "id");
  const status = KIWIFY_STATUS[lower(text(body, "order_status", "webhook_event_type", "status"))];
  if (!id || !status) return null;
  const amount = toCents(at(body, "Commissions.charge_amount") ?? at(body, "Commissions.product_base_price") ?? at(body, "amount"));
  return sale("kiwify", {
    externalId: id,
    status,
    kind: /bump/i.test(text(body, "Product.product_name") ?? "") ? "BUMP" : "FRONT",
    product: text(body, "Product.product_name", "product_name"),
    amountCents: amount ?? 0,
    currency: cur(text(body, "Commissions.currency", "currency")),
    occurredAt: toDate(at(body, "approved_date") ?? at(body, "created_at"), now),
    utm: utmFrom(at(body, "TrackingParameters")),
    buyer: { email: text(body, "Customer.email", "customer.email"), phone: text(body, "Customer.mobile", "customer.mobile", "Customer.phone") },
    paymentMethod: normalizePayment(text(body, "payment_method", "Payment.payment_method")),
  });
}

// ---- Digistore24 (IPN): campos planos { event, order_id, amount, currency, product_name, campaignkey, custom, ... }; gringa (EUR/USD)
const DIGISTORE_EVENT: Record<string, SaleStatus> = { on_payment: "APROVADA", payment: "APROVADA", on_refund: "REEMBOLSADA", refund: "REEMBOLSADA", on_chargeback: "CHARGEBACK", chargeback: "CHARGEBACK", on_payment_missed: "RECUSADA", on_rebill_cancelled: "RECUSADA" };

function parseDigistore(body: unknown, now = new Date()): NormalizedSale | null {
  const id = text(body, "order_id", "transaction_id");
  const status = DIGISTORE_EVENT[lower(text(body, "event"))];
  if (!id || !status) return null;
  const isUpsell = /upsell/i.test(text(body, "billing_type", "product_name", "upgrade_type") ?? "");
  return sale("digistore24", {
    externalId: id,
    status,
    kind: isUpsell ? "UPSELL" : "FRONT",
    product: text(body, "product_name"),
    amountCents: toCents(at(body, "amount") ?? at(body, "amount_brutto")) ?? 0,
    currency: cur(text(body, "currency")),
    occurredAt: toDate(at(body, "event_time") ?? at(body, "order_date"), now),
    utm: utmFrom(text(body, "custom", "custom_key"), text(body, "campaignkey") ? { utm_campaign: text(body, "campaignkey") } : null, isObj(body) ? body : null),
    buyer: { email: text(body, "email"), phone: text(body, "address_phone_no", "address_mobile_no") },
    paymentMethod: normalizePayment(text(body, "pay_method", "paymethod", "payment_method")),
  });
}

// ---- Genérico: o JSON já no formato do painel (para quem monta o aviso na mão ou usa outra plataforma).
// { id, status: "paid|pending|refunded|chargeback|refused", amount: 97.5, currency: "BRL", product, kind, created_at, utm_source, utm_campaign, utm_content, ... }
const GENERIC_STATUS: Record<string, SaleStatus> = { paid: "APROVADA", approved: "APROVADA", aprovada: "APROVADA", pending: "PENDENTE", pendente: "PENDENTE", refunded: "REEMBOLSADA", reembolsada: "REEMBOLSADA", chargeback: "CHARGEBACK", refused: "RECUSADA", recusada: "RECUSADA", canceled: "RECUSADA" };
const GENERIC_KIND: Record<string, SaleKind> = { front: "FRONT", bump: "BUMP", upsell: "UPSELL", downsell: "DOWNSELL" };

function parseGeneric(body: unknown, now = new Date()): NormalizedSale | null {
  const id = text(body, "id", "order_id", "transaction_id");
  const status = GENERIC_STATUS[lower(text(body, "status"))];
  if (!id || !status) return null;
  return sale("generico", {
    externalId: id,
    status,
    kind: GENERIC_KIND[lower(text(body, "kind", "tipo"))] ?? "FRONT",
    product: text(body, "product", "produto"),
    amountCents: toCents(at(body, "amount") ?? at(body, "valor")) ?? 0,
    currency: cur(text(body, "currency", "moeda")),
    occurredAt: toDate(at(body, "created_at") ?? at(body, "date"), now),
    utm: utmFrom(isObj(body) ? body : NO_UTM),
    buyer: { email: text(body, "email"), phone: text(body, "phone", "telefone") },
    paymentMethod: normalizePayment(text(body, "payment_method", "pagamento", "forma_pagamento")),
  });
}

// ---- Ticto (postback v2): { status, status_date, payment_method, tracking: { utm_* , src, sck }, order: { hash, paid_amount (centavos) }, item: { product_name }, customer }
// O campo tracking vem com "Não Informado" quando a UTM está vazia: isso vira "sem valor".
const TICTO_STATUS: Record<string, SaleStatus> = {
  authorized: "APROVADA", waiting_payment: "PENDENTE", pix_created: "PENDENTE", bank_slip_created: "PENDENTE",
  refused: "RECUSADA", pix_expired: "RECUSADA", bank_slip_delayed: "RECUSADA", refunded: "REEMBOLSADA", chargeback: "CHARGEBACK",
};

/** Data no horário de Brasília quando a plataforma manda "2024-05-20 14:49:14" sem fuso. */
const brDate = (v: unknown, fallback: Date): Date => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(v.trim()) ? toDate(`${v.trim().replace(" ", "T")}-03:00`, fallback) : toDate(v, fallback));

/** Telefone em texto ou em pedaços ({ ddi, ddd, number }). */
function phoneOf(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number") return String(v);
  if (isObj(v)) {
    const parts = [v.ddi ?? v.country_code, v.ddd ?? v.area_code, v.number ?? v.phone ?? v.phone_number].filter((x) => typeof x === "string" || typeof x === "number").join("");
    return parts || null;
  }
  return null;
}

/** Tira os valores vazios que as plataformas usam ("Não Informado", "-", "null") para a UTM não virar texto lixo. */
function realValues(o: unknown): Record<string, unknown> | null {
  if (!isObj(o)) return null;
  return Object.fromEntries(Object.entries(o).filter(([, v]) => !(typeof v === "string" && /^(n[aã]o informado|-|null|undefined)?$/i.test(v.trim()))));
}

/** Quem recebe o aviso como afiliado, coprodutor etc. ganha só a comissão dele. Só vale quando a Ticto manda uma única entrada (a de quem recebe). */
const TICTO_COMISSAO: Record<string, string> = { affiliate: "affiliates", coproducer: "coproducers" };
function comissaoTicto(body: unknown): number | null {
  const lista = at(body, TICTO_COMISSAO[lower(text(body, "commission_type"))] ?? "");
  const valor = Array.isArray(lista) && lista.length === 1 ? (lista[0] as { amount?: unknown })?.amount : null;
  return typeof valor === "number" && valor >= 0 ? Math.round(valor) : null;
}

function parseTicto(body: unknown, now = new Date()): NormalizedSale | null {
  const id = text(body, "order.hash", "order.id", "transaction.hash");
  const status = TICTO_STATUS[lower(text(body, "status"))];
  if (!id || !status) return null;
  const paid = at(body, "order.paid_amount");
  return sale("ticto", {
    externalId: id,
    status,
    kind: "FRONT",
    product: text(body, "item.product_name", "item.offer_name"),
    amountCents: comissaoTicto(body) ?? (typeof paid === "number" ? Math.round(paid) : (toCents(paid) ?? 0)), // paid_amount já vem em centavos
    currency: "BRL",
    occurredAt: brDate(at(body, "status_date") ?? at(body, "order.order_date"), now),
    utm: utmFrom(realValues(at(body, "tracking")), realValues(at(body, "url_params.query_params"))),
    buyer: { email: text(body, "customer.email"), phone: phoneOf(at(body, "customer.phone")) },
    paymentMethod: normalizePayment(text(body, "payment_method")),
  });
}

// ---- Hubla (webhook 2.0): { type: "invoice.payment_succeeded", event: { product, invoice: { id, status, amount.totalCents, paymentMethod, paymentSession.utm }, user } }
const HUBLA_EVENT: Record<string, SaleStatus> = {
  "invoice.created": "PENDENTE", "invoice.payment_succeeded": "APROVADA", "invoice.payment_failed": "RECUSADA", "invoice.expired": "RECUSADA", "invoice.refunded": "REEMBOLSADA",
};
const HUBLA_STATUS: Record<string, SaleStatus> = { paid: "APROVADA", unpaid: "PENDENTE", pending: "PENDENTE", refunded: "REEMBOLSADA", canceled: "RECUSADA", cancelled: "RECUSADA", expired: "RECUSADA" };

function parseHubla(body: unknown, now = new Date()): NormalizedSale | null {
  const type = text(body, "type") ?? "";
  const status = type === "invoice.status_updated" ? HUBLA_STATUS[lower(text(body, "event.invoice.status"))] : HUBLA_EVENT[type];
  const id = text(body, "event.invoice.id");
  if (!id || !status) return null;
  const session = at(body, "event.invoice.paymentSession");
  const u = isObj(session) ? realValues(session.utm) : null;
  const paidAt = Array.isArray(at(body, "event.invoice.statusAt")) ? (at(body, "event.invoice.statusAt") as unknown[]).filter((s) => isObj(s) && s.status === "paid").map((s) => (s as Record<string, unknown>).when).pop() : null;
  const method = lower(text(body, "event.invoice.paymentMethod"));
  return sale("hubla", {
    externalId: id,
    status,
    kind: at(body, "event.invoice.parentInvoiceId") ? "BUMP" : "FRONT",
    product: text(body, "event.product.name"),
    amountCents: typeof at(body, "event.invoice.amount.totalCents") === "number" ? Math.round(at(body, "event.invoice.amount.totalCents") as number) : (toCents(at(body, "event.invoice.amount.total")) ?? 0),
    currency: cur(text(body, "event.invoice.currency")),
    occurredAt: toDate(paidAt ?? at(body, "event.invoice.saleDate") ?? at(body, "event.invoice.createdAt"), now),
    utm: utmFrom(u ? { utm_source: u.source, utm_medium: u.medium, utm_campaign: u.campaign, utm_content: u.content, utm_term: u.term } : null, isObj(session) ? { src: session.src, sck: session.sck } : null),
    buyer: { email: text(body, "event.user.email", "event.invoice.payer.email"), phone: phoneOf(at(body, "event.user.phone") ?? at(body, "event.invoice.payer.phone")) },
    paymentMethod: /apple|google/.test(method) ? "CARTAO" : normalizePayment(method),
  });
}

// ---- Cakto: { secret, event: "purchase_approved", data: {...pedido...} }. A V2 manda data como lista (principal, order bump, upsell...). Valores em reais.
const CAKTO_EVENT: Record<string, SaleStatus> = {
  purchase_approved: "APROVADA", subscription_renewed: "APROVADA", purchase_refused: "RECUSADA", pix_expirado: "RECUSADA", subscription_renewal_refused: "RECUSADA",
  refund: "REEMBOLSADA", chargeback: "CHARGEBACK", boleto_gerado: "PENDENTE", pix_gerado: "PENDENTE", picpay_gerado: "PENDENTE",
};
const CAKTO_KIND: Record<string, SaleKind> = { main: "FRONT", orderbump: "BUMP", order_bump: "BUMP", upsell: "UPSELL", downsell: "DOWNSELL" };

function caktoOrder(event: string, d: unknown, now: Date): NormalizedSale | null {
  const status = CAKTO_EVENT[event];
  const id = text(d, "id", "refId");
  if (!id || !status) return null;
  return sale("cakto", {
    externalId: id,
    status,
    kind: CAKTO_KIND[lower(text(d, "offer_type"))] ?? "FRONT",
    product: text(d, "product.name", "offer.name"),
    amountCents: toCents(at(d, "amount") ?? at(d, "baseAmount")) ?? 0,
    currency: cur(text(d, "currency")),
    occurredAt: toDate(at(d, "paidAt") ?? at(d, "createdAt"), now),
    utm: utmFrom(isObj(d) ? { utm_source: d.utm_source, utm_medium: d.utm_medium, utm_campaign: d.utm_campaign, utm_content: d.utm_content, utm_term: d.utm_term, sck: d.sck } : null),
    buyer: { email: text(d, "customer.email"), phone: phoneOf(at(d, "customer.phone")) },
    paymentMethod: normalizePayment(text(d, "paymentMethod")),
  });
}

function parseCaktoMany(body: unknown, now = new Date()): NormalizedSale[] {
  const event = lower(text(body, "event"));
  const data = isObj(body) ? body.data : null;
  const list = Array.isArray(data) ? data : data ? [data] : [];
  return list.map((d) => caktoOrder(event, d, now)).filter((s): s is NormalizedSale => s !== null);
}

// ---- Perfect Pay (PostBack): { code, sale_amount (reais), sale_status_enum (normalizado), payment_format_enum, product.name, customer, metadata: { utm_*, src, sck } }
const PERFECTPAY_STATUS: Record<number, SaleStatus> = { 1: "PENDENTE", 2: "APROVADA", 3: "PENDENTE", 5: "RECUSADA", 6: "RECUSADA", 7: "REEMBOLSADA", 9: "CHARGEBACK", 13: "RECUSADA", 15: "RECUSADA" };
const PERFECTPAY_KIND: Record<number, SaleKind> = { 1: "FRONT", 2: "BUMP", 3: "UPSELL" };
const PERFECTPAY_CURRENCY: Record<number, string> = { 1: "BRL", 2: "USD", 3: "EUR" };

function parsePerfectPay(body: unknown, now = new Date()): NormalizedSale | null {
  const id = text(body, "code");
  const raw = Number(at(body, "sale_status_enum"));
  const status = PERFECTPAY_STATUS[raw];
  if (!id || !status) return null;
  const amount = at(body, "sale_amount");
  return sale("perfectpay", {
    externalId: id,
    status,
    kind: PERFECTPAY_KIND[Number(at(body, "payment_format_enum"))] ?? "FRONT",
    product: text(body, "product.name", "plan.name"),
    amountCents: typeof amount === "number" ? Math.round(amount * 100) : (toCents(amount) ?? 0),
    currency: text(body, "currency_enum_key") ? cur(text(body, "currency_enum_key")) : (PERFECTPAY_CURRENCY[Number(at(body, "currency_enum"))] ?? "BRL"),
    occurredAt: brDate(at(body, "date_approved") ?? at(body, "date_created"), now),
    utm: utmFrom(isObj(at(body, "metadata")) ? (at(body, "metadata") as Record<string, unknown>) : null),
    buyer: { email: text(body, "customer.email"), phone: text(body, "customer.phone_formated_ddi") ?? phoneOf({ ddi: at(body, "customer.phone_extension"), ddd: at(body, "customer.phone_area_code"), number: at(body, "customer.phone_number") }) },
    paymentMethod: normalizePayment(text(body, "payment_type_enum_key", "payment_method_enum_key")),
  });
}

// ---- Kirvano: { event: "SALE_APPROVED", sale_id, status, payment_method, total_price: "R$ 169,80", products: [{ name }], customer, utm: { utm_* } }
// Sem documentação pública dos campos: o formato segue os exemplos da central de ajuda da Kirvano e das integrações parceiras. Confirme com uma venda de teste.
function kirvanoStatus(body: unknown): SaleStatus | null {
  const e = lower(text(body, "event")).replace(/^on_/, "");
  if (/abandon|cart/.test(e)) return null;
  if (/approved/.test(e)) return "APROVADA";
  if (/refund/.test(e)) return "REEMBOLSADA";
  if (/charge_?back/.test(e)) return "CHARGEBACK";
  if (/refused|rejected|expired|canceled|cancelled/.test(e)) return "RECUSADA";
  if (/generated|pending/.test(e)) return "PENDENTE";
  const s = lower(text(body, "status"));
  return ({ approved: "APROVADA", paid: "APROVADA", pending: "PENDENTE", refunded: "REEMBOLSADA", chargeback: "CHARGEBACK", refused: "RECUSADA", canceled: "RECUSADA" } as Record<string, SaleStatus>)[s] ?? null;
}

function parseKirvano(body: unknown, now = new Date()): NormalizedSale | null {
  const id = text(body, "sale_id", "checkout_id");
  const status = kirvanoStatus(body);
  if (!id || !status) return null;
  const products = at(body, "products");
  const first = Array.isArray(products) && isObj(products[0]) ? products[0] : null;
  return sale("kirvano", {
    externalId: id,
    status,
    kind: isObj(first) && first.is_order_bump === true ? "BUMP" : "FRONT",
    product: isObj(first) ? text(first, "name") : null,
    amountCents: toCents(at(body, "total_price")) ?? 0,
    currency: "BRL",
    occurredAt: toDate(at(body, "created_at") ?? at(body, "approved_at"), now),
    utm: utmFrom(isObj(at(body, "utm")) ? (at(body, "utm") as Record<string, unknown>) : null),
    buyer: { email: text(body, "customer.email"), phone: phoneOf(at(body, "customer.phone_number")) },
    paymentMethod: normalizePayment(text(body, "payment_method")),
  });
}

// ---- XPag (webhook da cobrança, https://xpag.global/docs/webhooks): { type: "cashin", status: "confirmed|completed|med|med_closed", external_id, transaction_id,
// e2e, amount (em reais, decimal), currency, method: "PIX"..., updated_at: "AAAA-MM-DD HH:MM:SS", med?: { result: "merchant|payer" } }. Saque (cashout) é ignorado.
// A XPag não manda produto, cliente nem UTM no aviso: a venda chega sem origem de anúncio.
function parseXpag(body: unknown, now = new Date()): NormalizedSale | null {
  if (lower(text(body, "type")) !== "cashin") return null;
  const st = lower(text(body, "status"));
  const result = lower(text(body, "med.result"));
  const status: SaleStatus | null = st === "confirmed" || st === "completed" ? "APROVADA" : st === "med" ? "CHARGEBACK" : st === "med_closed" ? (result === "merchant" ? "APROVADA" : "CHARGEBACK") : null;
  const id = text(body, "external_id", "transaction_id", "e2e");
  if (!id || !status) return null;
  return sale("xpag", {
    externalId: id,
    status,
    kind: "FRONT",
    product: null,
    amountCents: toCents(at(body, "amount")) ?? 0,
    currency: cur(text(body, "currency")),
    occurredAt: brDate(at(body, "updated_at"), now),
    utm: NO_UTM,
    paymentMethod: normalizePayment(text(body, "method")),
  });
}

// ---- Stripe (webhook de eventos, https://docs.stripe.com/webhooks): { type, created, data: { object } }. Valores já em centavos inteiros, moeda em minúsculas.
// Eventos usados: checkout.session.completed (paga = aprovada; boleto/Pix ainda não pago = pendente), checkout.session.async_payment_succeeded / _failed / expired,
// charge.refunded e charge.dispute.created. O id da venda é o do PaymentIntent, o mesmo em todos os eventos da cobrança, então reembolso e chargeback atualizam a mesma venda.
// A Stripe não manda produto no evento (só com expansão): vem de metadata.product, se a loja preencher. UTM: metadata.utm_* ou client_reference_id ("utm_source=..&utm_campaign=..").
function stripeStatus(type: string, obj: unknown): SaleStatus | null {
  if (type === "checkout.session.completed") return lower(text(obj, "payment_status")) === "paid" || lower(text(obj, "payment_status")) === "no_payment_required" ? "APROVADA" : "PENDENTE";
  if (type === "checkout.session.async_payment_succeeded") return "APROVADA";
  if (type === "checkout.session.async_payment_failed" || type === "checkout.session.expired") return "RECUSADA";
  if (type === "charge.refunded") return "REEMBOLSADA";
  if (type === "charge.dispute.created") return "CHARGEBACK";
  return null;
}

function parseStripe(body: unknown, now = new Date()): NormalizedSale | null {
  const type = text(body, "type") ?? "";
  const obj = at(body, "data.object");
  const status = stripeStatus(type, obj);
  if (!status || !isObj(obj)) return null;
  const isSession = type.startsWith("checkout.session.");
  // Cobrança avulsa (mode=payment). Assinatura e configuração não são venda de produto.
  if (isSession && text(obj, "mode") && text(obj, "mode") !== "payment") return null;
  const id = text(obj, "payment_intent") ?? (isSession ? text(obj, "id") : null);
  const cents = Number(isSession ? at(obj, "amount_total") : at(obj, "amount"));
  const meta = at(obj, "metadata");
  const metaUtm = isObj(meta) ? meta : null;
  return sale("stripe", {
    externalId: id ?? "",
    status,
    kind: "FRONT",
    product: text(meta, "product", "product_name") ?? text(obj, "description"),
    amountCents: Number.isFinite(cents) && cents >= 0 ? Math.round(cents) : 0,
    currency: cur(text(obj, "currency")),
    occurredAt: toDate(at(obj, "created"), now),
    utm: utmFrom(metaUtm, text(obj, "client_reference_id")),
    buyer: { email: text(obj, "customer_details.email", "billing_details.email", "receipt_email"), phone: text(obj, "customer_details.phone", "billing_details.phone") },
    paymentMethod: normalizePayment((Array.isArray(obj.payment_method_types) && typeof obj.payment_method_types[0] === "string" ? obj.payment_method_types[0] : null) ?? text(obj, "payment_method_details.type")),
  });
}

// ---- Taxa do gateway lida do próprio aviso: o painel desconta a taxa real de cada venda, sem configurar nada.
const CHAVES_TAXA = /^(fee|fees|fee_amount|fee_cents|gateway_fee|platform_fee|service_fee|marketplace_fee|processing_fee|taxa|taxas|taxa_gateway|taxa_plataforma|kiwify_fee|hubla_fee|ticto_fee|commission_fee)$/i;
const CHAVES_LIQUIDO = /^(net_amount|net_value|net_cents|liquid_amount|valor_liquido|producer_amount|producer_commission|seller_amount|my_commission|valor_recebido|amount_net)$/i;

/** Valor que cabe como taxa (entre 1% e 30% da venda): tenta como centavos e depois como reais. Fora disso não é taxa: null. */
function taxaPlausivel(raw: unknown, bruto: number): number | null {
  const candidatos: number[] = [];
  if (typeof raw === "number" && Number.isFinite(raw)) candidatos.push(Math.round(raw), Math.round(raw * 100));
  else if (typeof raw === "string") { const c = toCents(raw); if (c !== null) candidatos.push(c); }
  return candidatos.find((c) => c >= bruto * 0.01 && c <= bruto * 0.3) ?? null; // taxa de gateway real fica entre 1% e 30%
}

/** Procura, em qualquer ponto do aviso, a taxa (ou o líquido do produtor, de onde a taxa sai por diferença). */
function acha(o: unknown, re: RegExp, fundo = 0): unknown {
  if (fundo > 4 || !o || typeof o !== "object") return null;
  if (Array.isArray(o)) { for (const x of o) { const r = acha(x, re, fundo + 1); if (r !== null) return r; } return null; }
  for (const [k, v] of Object.entries(o)) if (re.test(k) && (typeof v === "number" || typeof v === "string")) return v;
  for (const v of Object.values(o)) { const r = acha(v, re, fundo + 1); if (r !== null) return r; }
  return null;
}

export function taxaDoAviso(gateway: string, body: unknown, bruto: number): number | null {
  if (bruto <= 0) return null;
  if (gateway === "ticto") {
    // Campo oficial, em centavos. Para afiliado e coprodutor o valor da venda já é a comissão limpa: não há taxa a tirar.
    const tipo = lower(text(body, "commission_type"));
    if (tipo && tipo !== "producer") return null;
    const comissao = at(body, "marketplace_commission");
    if (typeof comissao === "number" && comissao > 0 && comissao < bruto) return Math.round(comissao);
  }
  if (gateway === "hotmart") {
    const lista = at(body, "data.commissions");
    if (Array.isArray(lista)) {
      const t = lista.filter((c) => isObj(c) && String(c.source).toUpperCase() === "MARKETPLACE").reduce((a: number, c) => a + (toCents((c as Record<string, unknown>).value) ?? 0), 0);
      if (t >= bruto * 0.01 && t <= bruto * 0.3) return t;
    }
  }
  const direta = taxaPlausivel(acha(body, CHAVES_TAXA), bruto);
  if (direta) return direta;
  const liquido = acha(body, CHAVES_LIQUIDO);
  for (const c of typeof liquido === "number" ? [Math.round(liquido), Math.round(liquido * 100)] : typeof liquido === "string" ? [toCents(liquido) ?? -1] : []) {
    if (c > 0 && c < bruto && bruto - c >= bruto * 0.01 && bruto - c <= bruto * 0.3) return bruto - c;
  }
  return null;
}

const comTaxa = (g: Gateway): Gateway => (g.slug === "stripe" || g.slug === "generico" ? g : {
  ...g,
  parse: (body, now) => {
    const v = g.parse(body, now);
    if (!v || v.status !== "APROVADA") return v;
    const fee = taxaDoAviso(g.slug, body, v.amountCents);
    return fee ? { ...v, feeCents: fee } : v;
  },
});

export const GATEWAYS: readonly Gateway[] = ([
  { slug: "ticto", label: "Ticto", foreign: false, parse: parseTicto },
  { slug: "hubla", label: "Hubla", foreign: false, parse: parseHubla },
  { slug: "hotmart", label: "Hotmart", foreign: false, parse: parseHotmart },
  { slug: "kirvano", label: "Kirvano", foreign: false, parse: parseKirvano },
  { slug: "cakto", label: "Cakto", foreign: false, parse: (b, n) => parseCaktoMany(b, n)[0] ?? null, parseMany: parseCaktoMany },
  { slug: "kiwify", label: "Kiwify", foreign: false, parse: parseKiwify },
  { slug: "perfectpay", label: "Perfect Pay", foreign: false, parse: parsePerfectPay },
  { slug: "digistore24", label: "Digistore24", foreign: true, parse: parseDigistore },
  { slug: "xpag", label: "XPag", foreign: false, parse: parseXpag },
  { slug: "stripe", label: "Stripe", foreign: true, parse: parseStripe },
  { slug: "generico", label: "Outro (formato do painel)", foreign: false, parse: parseGeneric },
] as Gateway[]).map(comTaxa);

export const getGateway = (slug: string): Gateway | undefined => GATEWAYS.find((g) => g.slug === slug);
export const isGatewaySlug = (slug: unknown): slug is string => typeof slug === "string" && GATEWAYS.some((g) => g.slug === slug);

/**
 * Origem da venda na Meta, pela convenção de parâmetros do anúncio: utm_campaign = id da campanha, utm_medium = id do conjunto, utm_content = id do anúncio.
 * Só vale id numérico (é o formato dos ids da Meta); nome ou texto livre não é origem.
 */
export function metaOrigin(utm: Utm): { campaignId: string | null; adsetId: string | null; adId: string | null } {
  const id = (v: string | null) => (v && /^\d{6,25}$/.test(v) ? v : null);
  return { campaignId: id(utm.campaign), adsetId: id(utm.medium), adId: id(utm.content) };
}
