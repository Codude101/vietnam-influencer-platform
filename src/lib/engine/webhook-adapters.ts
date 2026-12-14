import { z } from "zod";
import { hashPii } from "../crypto";
import { dec, Decimal } from "../decimal";

export interface NormalizedOrderItem {
  sku: string;
  quantity: number;
  unitPriceAmount: Decimal;
  grossAmount: Decimal;
  discountAmount: Decimal;
  vatAmount: Decimal;
  refundedAmount: Decimal;
  claimCodeUsed?: string | null;
}

export interface NormalizedOrderEvent {
  eventType: "order.paid" | "order.refunded";
  provider: "generic" | "shopify" | "haravan" | "sapo";
  externalOrderId: string;
  webhookIdempotencyKey: string;
  currency: string;
  customerIdRaw: string;
  customerEmailRaw?: string | null;
  customerPhoneRaw?: string | null;
  customerHash: string;
  customerEmailHash: string | null;
  customerPhoneHash: string | null;
  isPatientReferral: boolean;
  referralCodeUsed?: string | null;
  collabCodeUsed?: string | null;
  claimCodeUsed?: string | null;
  referralTouchTimestamp?: Date | null;
  shippingAmount: Decimal;
  refundAmountDelta?: Decimal; // Used when a refund event specifies order-level or item-level refund
  occurredAt: Date;
  items: NormalizedOrderItem[];
}

const genericSchema = z.object({
  event_type: z.enum(["order.paid", "order.refunded"]).default("order.paid"),
  provider: z.enum(["generic", "shopify", "haravan", "sapo"]).default("generic"),
  idempotency_key: z.string().min(3),
  external_order_id: z.string().min(1),
  currency: z.string().default("VND"),
  occurred_at: z.string().datetime().optional(),
  customer: z.object({
    id: z.string().optional(),
    email: z.string().optional().nullable(),
    phone: z.string().optional().nullable(),
  }),
  referral_code: z.string().optional().nullable(),
  collab_code: z.string().optional().nullable(),
  claim_code: z.string().optional().nullable(),
  referral_touch_at: z.string().datetime().optional().nullable(),
  is_patient_referral: z.boolean().optional().default(false),
  shipping_amount: z.union([z.string(), z.number()]).optional().default(0),
  refund_amount: z.union([z.string(), z.number()]).optional(),
  items: z
    .array(
      z.object({
        sku: z.string().min(1),
        quantity: z.number().int().positive(),
        unit_price: z.union([z.string(), z.number()]),
        discount_amount: z.union([z.string(), z.number()]).optional().default(0),
        vat_amount: z.union([z.string(), z.number()]).optional().default(0),
        refunded_amount: z.union([z.string(), z.number()]).optional().default(0),
        claim_code: z.string().optional().nullable(),
      })
    )
    .default([]),
});

export function normalizeOrderWebhook(
  rawPayload: Record<string, unknown>,
  headers: {
    providerHint?: string | null;
    topicHint?: string | null;
    idempotencyHeader?: string | null;
  } = {}
): NormalizedOrderEvent {
  const providerHint = (
    headers.providerHint ??
    (typeof rawPayload.provider === "string" ? rawPayload.provider : "generic")
  ).toLowerCase();

  // Adapter 1: Shopify orders/paid or refunds/create payload
  if (providerHint === "shopify" || ("line_items" in rawPayload && "id" in rawPayload && !("external_order_id" in rawPayload))) {
    const topic = headers.topicHint ?? (rawPayload.refund_line_items ? "refunds/create" : "orders/paid");
    const isRefund = topic.includes("refund");
    const extId = String(rawPayload.order_id ?? rawPayload.id);
    const idemKey =
      headers.idempotencyHeader ??
      String(rawPayload.webhook_id ?? `shopify_${topic}_${extId}_${rawPayload.updated_at ?? Date.now()}`);
    const noteAttrs = Array.isArray(rawPayload.note_attributes)
      ? (rawPayload.note_attributes as Array<{ name?: string; value?: string }>)
      : [];
    const findAttr = (k: string) => noteAttrs.find((a) => a.name === k)?.value ?? null;
    const customer = (rawPayload.customer as Record<string, unknown> | undefined) ?? {};
    const email = (customer.email as string | undefined) ?? (rawPayload.email as string | undefined) ?? null;
    const phone = (customer.phone as string | undefined) ?? (rawPayload.phone as string | undefined) ?? null;
    const custId = String(customer.id ?? email ?? phone ?? `anon_${extId}`);

    const lineItems = Array.isArray(rawPayload.line_items)
      ? (rawPayload.line_items as Array<Record<string, unknown>>)
      : [];

    const items: NormalizedOrderItem[] = lineItems.map((li) => {
      const qty = Number(li.quantity ?? 1);
      const unitPrice = dec(String(li.price ?? 0));
      const discount = dec(String(li.total_discount ?? 0));
      const taxLines = Array.isArray(li.tax_lines) ? (li.tax_lines as Array<{ price?: string | number }>) : [];
      const vat = taxLines.reduce((acc, t) => acc.plus(dec(t.price ?? 0)), dec(0));
      return {
        sku: String(li.sku ?? "UNKNOWN"),
        quantity: qty,
        unitPriceAmount: unitPrice,
        grossAmount: unitPrice.mul(qty),
        discountAmount: discount,
        vatAmount: vat,
        refundedAmount: dec(0),
        claimCodeUsed: findAttr("claim_code"),
      };
    });

    const refundTotal = isRefund
      ? dec(String(rawPayload.refund_amount ?? rawPayload.total_refunded_set ?? 0))
      : undefined;

    return {
      eventType: isRefund ? "order.refunded" : "order.paid",
      provider: "shopify",
      externalOrderId: extId,
      webhookIdempotencyKey: idemKey,
      currency: String(rawPayload.currency ?? "VND").toUpperCase(),
      customerIdRaw: custId,
      customerEmailRaw: email,
      customerPhoneRaw: phone,
      customerHash: hashPii(custId) ?? custId,
      customerEmailHash: hashPii(email),
      customerPhoneHash: hashPii(phone),
      isPatientReferral: findAttr("is_patient_referral") === "true",
      referralCodeUsed: findAttr("referral_code") ?? (rawPayload.landing_site_ref as string | undefined) ?? null,
      collabCodeUsed: findAttr("collab_code"),
      claimCodeUsed: findAttr("claim_code"),
      referralTouchTimestamp: findAttr("referral_touch_at") ? new Date(findAttr("referral_touch_at")!) : null,
      shippingAmount: dec(String(rawPayload.total_shipping_price ?? 0)),
      refundAmountDelta: refundTotal,
      occurredAt: rawPayload.processed_at ? new Date(String(rawPayload.processed_at)) : new Date(),
      items,
    };
  }

  // Adapter 2: Haravan / Sapo Vietnam e-commerce webhook format
  if ((providerHint === "haravan" || providerHint === "sapo") && !("external_order_id" in rawPayload)) {
    const finStatus = String(rawPayload.financial_status ?? "paid").toLowerCase();
    const isRefund = finStatus.includes("refund");
    const extId = String(rawPayload.order_number ?? rawPayload.id);
    const idemKey =
      headers.idempotencyHeader ?? `vn_${providerHint}_${finStatus}_${extId}`;
    const email = (rawPayload.email as string | undefined) ?? null;
    const billing = (rawPayload.billing_address as Record<string, unknown> | undefined) ?? {};
    const phone = (billing.phone as string | undefined) ?? null;
    const custId = String(email ?? phone ?? `cust_${extId}`);
    const lineItems = Array.isArray(rawPayload.line_items)
      ? (rawPayload.line_items as Array<Record<string, unknown>>)
      : [];

    return {
      eventType: isRefund ? "order.refunded" : "order.paid",
      provider: providerHint === "sapo" ? "sapo" : "haravan",
      externalOrderId: extId,
      webhookIdempotencyKey: idemKey,
      currency: String(rawPayload.currency ?? "VND").toUpperCase(),
      customerIdRaw: custId,
      customerEmailRaw: email,
      customerPhoneRaw: phone,
      customerHash: hashPii(custId) ?? custId,
      customerEmailHash: hashPii(email),
      customerPhoneHash: hashPii(phone),
      isPatientReferral: Boolean(rawPayload.is_patient_referral),
      referralCodeUsed: (rawPayload.utm_code as string | undefined) ?? (rawPayload.ref_code as string | undefined) ?? null,
      collabCodeUsed: (rawPayload.collab_code as string | undefined) ?? null,
      claimCodeUsed: (rawPayload.claim_code as string | undefined) ?? null,
      referralTouchTimestamp: null,
      shippingAmount: dec(String(rawPayload.total_shipping ?? 0)),
      refundAmountDelta: rawPayload.refund_amount !== undefined ? dec(String(rawPayload.refund_amount)) : undefined,
      occurredAt: rawPayload.created_at ? new Date(String(rawPayload.created_at)) : new Date(),
      items: lineItems.map((li) => {
        const qty = Number(li.quantity ?? 1);
        const price = dec(String(li.price ?? 0));
        return {
          sku: String(li.sku ?? "UNKNOWN"),
          quantity: qty,
          unitPriceAmount: price,
          grossAmount: price.mul(qty),
          discountAmount: dec(String(li.total_discount ?? 0)),
          vatAmount: dec(String(li.tax_amount ?? 0)),
          refundedAmount: dec(0),
          claimCodeUsed: null,
        };
      }),
    };
  }

  // Canonical Generic Provider Schema
  const parsed = genericSchema.parse({
    ...rawPayload,
    idempotency_key:
      rawPayload.idempotency_key ?? headers.idempotencyHeader ?? undefined,
  });

  const custKey =
    parsed.customer.id ??
    parsed.customer.email ??
    parsed.customer.phone ??
    `anon_${parsed.external_order_id}`;

  return {
    eventType: parsed.event_type,
    provider: parsed.provider,
    externalOrderId: parsed.external_order_id,
    webhookIdempotencyKey: parsed.idempotency_key,
    currency: parsed.currency.toUpperCase(),
    customerIdRaw: custKey,
    customerEmailRaw: parsed.customer.email ?? null,
    customerPhoneRaw: parsed.customer.phone ?? null,
    customerHash: hashPii(custKey) ?? custKey,
    customerEmailHash: hashPii(parsed.customer.email ?? null),
    customerPhoneHash: hashPii(parsed.customer.phone ?? null),
    isPatientReferral: parsed.is_patient_referral,
    referralCodeUsed: parsed.referral_code ?? null,
    collabCodeUsed: parsed.collab_code ?? null,
    claimCodeUsed: parsed.claim_code ?? null,
    referralTouchTimestamp: parsed.referral_touch_at ? new Date(parsed.referral_touch_at) : null,
    shippingAmount: dec(parsed.shipping_amount),
    refundAmountDelta: parsed.refund_amount !== undefined ? dec(parsed.refund_amount) : undefined,
    occurredAt: parsed.occurred_at ? new Date(parsed.occurred_at) : new Date(),
    items: parsed.items.map((item) => {
      const unitPrice = dec(item.unit_price);
      return {
        sku: item.sku,
        quantity: item.quantity,
        unitPriceAmount: unitPrice,
        grossAmount: unitPrice.mul(item.quantity),
        discountAmount: dec(item.discount_amount),
        vatAmount: dec(item.vat_amount),
        refundedAmount: dec(item.refunded_amount),
        claimCodeUsed: item.claim_code ?? parsed.claim_code ?? null,
      };
    }),
  };
}
