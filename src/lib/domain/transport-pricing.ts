import { z } from "zod";

import {
  addBdtMoney,
  compareBdtMoney,
  multiplyBdtMoneyByQuantity,
  validateBdtMoney,
  type BdtMoney,
  type BdtRoundingRule,
} from "./logistics-pricing";
import {
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "./logistics-tracking";

export const transportPricingModeSchema = z.enum(["ESTIMATE", "FIXED", "CONFIRMATION_REQUIRED"]);
export type TransportPricingMode = z.output<typeof transportPricingModeSchema>;

// Delegate all BDT syntax, range, normalization, and currency validation to the
// shared Logistics money contract. Do not add another money representation.
const bdtMoneySchema = z.unknown().transform((value, context): BdtMoney => {
  try {
    return validateBdtMoney(value);
  } catch {
    context.addIssue({ code: "custom", message: "Invalid BDT monetary amount" });
    return z.NEVER;
  }
});

const quantitySchema = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/)
  .transform((value) => {
    const [whole, fraction = ""] = value.split(".");
    return `${whole}.${fraction.padEnd(3, "0")}`;
  });
const slabSchema = z.strictObject({
  fromInclusive: quantitySchema,
  untilExclusive: quantitySchema.nullable(),
  ratePerUnit: bdtMoneySchema,
});
const unitPricingSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("PER_UNIT"), ratePerUnit: bdtMoneySchema }),
  z.strictObject({
    kind: z.literal("SLABS"),
    method: z.enum(["PROGRESSIVE", "SINGLE_TIER"]),
    slabs: z.array(slabSchema).min(1).max(100),
  }),
]);
const chargeCalculationSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("FIXED"), amount: bdtMoneySchema }),
  z.strictObject({ kind: z.literal("PER_KM"), rate: bdtMoneySchema }),
  z.strictObject({ kind: z.literal("PER_KG"), rate: bdtMoneySchema }),
]);
const chargeSchema = z.strictObject({
  code: id,
  kind: z.enum([
    "DELIVERY_FEE",
    "LOADING",
    "UNLOADING",
    "WAITING",
    "URGENT_DELIVERY",
    "CANCELLATION",
    "OTHER",
  ]),
  enabled: z.boolean(),
  policyRevision: id,
  approvalStatus: z.enum(["DRAFT", "APPROVED", "REJECTED"]),
  effectiveFrom: time,
  effectiveUntil: time.nullable(),
  appliesToGoodsCategories: z.array(id).min(1).max(100),
  appliesToVehicleCategories: z.array(id).min(1).max(100),
  minimumDistanceKm: quantitySchema.nullable(),
  maximumDistanceKm: quantitySchema.nullable(),
  minimumWeightKg: quantitySchema.nullable(),
  maximumWeightKg: quantitySchema.nullable(),
  calculation: chargeCalculationSchema,
});

// Rates are policy inputs, not defaults. A zero rate is valid when explicitly
// supplied by an approved policy. Distance uses km and load uses kg.
export const transportPricingRuleSchema = z.strictObject({
  goodsCategory: id,
  vehicleCategory: id,
  mode: transportPricingModeSchema,
  baseFare: bdtMoneySchema,
  minimumFare: bdtMoneySchema,
  distancePricing: unitPricingSchema,
  weightPricing: unitPricingSchema,
  deliveryFees: z.array(chargeSchema).max(100),
  additionalCharges: z.array(chargeSchema).max(100),
});

export const transportPricingPolicySchema = z
  .strictObject({
    scope: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("DEFAULT") }),
      z.strictObject({ kind: z.literal("PROVIDER"), providerId: id }),
    ]),
    version: id,
    revision: id,
    calculationRevision: id,
    calculation: z.strictObject({
      revision: id,
      formula: z.literal("BASE_PLUS_DIMENSIONS_AND_CHARGES"),
      dimensionCombination: z.enum(["SUM", "MAX"]),
      minimumFareBasis: z.enum(["BASE_AND_DIMENSIONS", "TOTAL"]),
      rounding: z.enum(["DOWN", "HALF_UP", "UP"]),
    }),
    effectiveFrom: time,
    effectiveUntil: time.nullable(),
    rules: z.array(transportPricingRuleSchema).min(1).max(1000),
  })
  .superRefine((policy, context) => {
    if (policy.effectiveUntil !== null && policy.effectiveUntil <= policy.effectiveFrom) {
      context.addIssue({
        code: "custom",
        path: ["effectiveUntil"],
        message: "Invalid transport pricing effective interval",
      });
    }

    const categories = new Set<string>();
    policy.rules.forEach((rule, ruleIndex) => {
      const pair = `${rule.goodsCategory}\u0000${rule.vehicleCategory}`;
      if (categories.has(pair)) {
        context.addIssue({
          code: "custom",
          path: ["rules", ruleIndex],
          message: "Duplicate goods and vehicle category rule",
        });
      }
      categories.add(pair);

      const charges = new Set<string>();
      [...rule.deliveryFees, ...rule.additionalCharges].forEach((charge, chargeIndex) => {
        if (charges.has(charge.code)) {
          context.addIssue({
            code: "custom",
            path: ["rules", ruleIndex, "charges", chargeIndex, "code"],
            message: "Duplicate additional charge code",
          });
        }
        charges.add(charge.code);
        if (
          charge.policyRevision !== policy.revision ||
          (charge.enabled && charge.approvalStatus !== "APPROVED") ||
          (charge.effectiveUntil !== null && charge.effectiveUntil <= charge.effectiveFrom) ||
          (charge.minimumDistanceKm !== null &&
            charge.maximumDistanceKm !== null &&
            charge.minimumDistanceKm >= charge.maximumDistanceKm) ||
          (charge.minimumWeightKg !== null &&
            charge.maximumWeightKg !== null &&
            charge.minimumWeightKg >= charge.maximumWeightKg)
        ) {
          context.addIssue({
            code: "custom",
            path: ["rules", ruleIndex, "charges", chargeIndex],
            message: "Invalid or unauthorized transport charge",
          });
        }
      });
      for (const pricing of [rule.distancePricing, rule.weightPricing]) {
        if (pricing.kind !== "SLABS") continue;
        let expectedStart = "0.000";
        pricing.slabs.forEach((slab, slabIndex) => {
          if (
            slab.fromInclusive !== expectedStart ||
            (slab.untilExclusive !== null && slab.untilExclusive <= slab.fromInclusive) ||
            (slab.untilExclusive === null && slabIndex !== pricing.slabs.length - 1)
          ) {
            context.addIssue({
              code: "custom",
              path: ["rules", ruleIndex, "slabs", slabIndex],
              message: "Invalid or incomplete transport pricing slabs",
            });
          }
          if (slab.untilExclusive !== null) expectedStart = slab.untilExclusive;
        });
        if (pricing.slabs.at(-1)?.untilExclusive !== null) {
          context.addIssue({
            code: "custom",
            path: ["rules", ruleIndex],
            message: "Transport pricing slabs must cover unbounded quantities",
          });
        }
      }
    });
  });

export type TransportPricingPolicyInput = z.input<typeof transportPricingPolicySchema>;
export type TransportPricingPolicy = Readonly<z.output<typeof transportPricingPolicySchema>>;

// This approval must come from a trusted server-side policy registry or
// authorization adapter. A client-supplied object with these fields is not proof
// of approval. Revisions bind approval to one immutable policy version.
const trustedApprovalSchema = z.strictObject({
  status: z.literal("APPROVED"),
  policyVersion: id,
  revision: id,
  calculationRevision: id,
  approvedBy: id,
  approvedAt: time,
});
export type TrustedTransportPricingApproval = z.input<typeof trustedApprovalSchema>;

function freezeDeep<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}

/**
 * Validates policy shape and its separately supplied trusted approval. The
 * approval adapter owns provenance; this pure function checks matching revision
 * and whether the policy is active at the supplied server evaluation time.
 */
export function validateTransportPricingPolicy(
  input: unknown,
  trustedApproval: unknown,
  evaluatedAt: string,
): TransportPricingPolicy {
  const policy = transportPricingPolicySchema.safeParse(input);
  const approval = trustedApprovalSchema.safeParse(trustedApproval);
  const now = time.safeParse(evaluatedAt);
  if (!policy.success || !approval.success || !now.success)
    throw new Error("Transport pricing policy unavailable");

  if (
    approval.data.policyVersion !== policy.data.version ||
    approval.data.revision !== policy.data.revision ||
    approval.data.calculationRevision !== policy.data.calculationRevision ||
    policy.data.calculation.revision !== policy.data.calculationRevision ||
    approval.data.approvedAt > now.data ||
    now.data < policy.data.effectiveFrom ||
    (policy.data.effectiveUntil !== null && now.data >= policy.data.effectiveUntil)
  )
    throw new Error("Transport pricing policy unavailable");

  return freezeDeep(policy.data);
}

/** Resolves only an exact category pair; missing coverage is denied. */
export function resolveTransportPricingRule(
  policy: TransportPricingPolicy,
  input: { goodsCategory: string; vehicleCategory: string },
) {
  const goodsCategory = id.safeParse(input?.goodsCategory);
  const vehicleCategory = id.safeParse(input?.vehicleCategory);
  if (!goodsCategory.success || !vehicleCategory.success)
    throw new Error("Transport pricing rule unavailable");

  const rule = policy.rules.find(
    (candidate) =>
      candidate.goodsCategory === goodsCategory.data &&
      candidate.vehicleCategory === vehicleCategory.data,
  );
  if (!rule) throw new Error("Transport pricing rule unavailable");
  return rule;
}

function quantityUnits(input: unknown): bigint {
  const parsed = quantitySchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid transport pricing quantity");
  const [whole, fraction = ""] = parsed.data.split(".");
  return BigInt(whole) * BigInt(1000) + BigInt(fraction.padEnd(3, "0"));
}

function quantityFromUnits(units: bigint): string {
  const whole = units / BigInt(1000);
  const fraction = (units % BigInt(1000)).toString().padStart(3, "0");
  return `${whole}.${fraction}`;
}

function applyUnitPricing(
  pricing: z.output<typeof unitPricingSchema>,
  quantity: string,
  rounding: BdtRoundingRule,
): BdtMoney {
  const units = quantityUnits(quantity);
  if (pricing.kind === "PER_UNIT")
    return multiplyBdtMoneyByQuantity(pricing.ratePerUnit, quantity, rounding);

  if (pricing.method === "SINGLE_TIER") {
    const selected = pricing.slabs.find(
      (slab) =>
        units >= quantityUnits(slab.fromInclusive) &&
        (slab.untilExclusive === null || units < quantityUnits(slab.untilExclusive)),
    );
    if (!selected) throw new Error("Transport pricing slab unavailable");
    return multiplyBdtMoneyByQuantity(selected.ratePerUnit, quantity, rounding);
  }

  let total: BdtMoney = { amount: "0.00", currency: "BDT" };
  for (const slab of pricing.slabs) {
    const start = quantityUnits(slab.fromInclusive);
    const end = slab.untilExclusive === null ? units : quantityUnits(slab.untilExclusive);
    const coveredUntil = units < end ? units : end;
    if (coveredUntil <= start) continue;
    total = addBdtMoney(
      total,
      multiplyBdtMoneyByQuantity(
        slab.ratePerUnit,
        quantityFromUnits(coveredUntil - start),
        rounding,
      ),
    );
  }
  return total;
}

function chargeApplies(
  charge: z.output<typeof chargeSchema>,
  context: {
    policyRevision: string;
    evaluatedAt: string;
    goodsCategory: string;
    vehicleCategory: string;
    distanceKm: string;
    weightKg: string;
  },
): boolean {
  const distance = quantityUnits(context.distanceKm);
  const weight = quantityUnits(context.weightKg);
  return (
    charge.enabled &&
    charge.approvalStatus === "APPROVED" &&
    charge.policyRevision === context.policyRevision &&
    context.evaluatedAt >= charge.effectiveFrom &&
    (charge.effectiveUntil === null || context.evaluatedAt < charge.effectiveUntil) &&
    charge.appliesToGoodsCategories.includes(context.goodsCategory) &&
    charge.appliesToVehicleCategories.includes(context.vehicleCategory) &&
    (charge.minimumDistanceKm === null || distance >= quantityUnits(charge.minimumDistanceKm)) &&
    (charge.maximumDistanceKm === null || distance < quantityUnits(charge.maximumDistanceKm)) &&
    (charge.minimumWeightKg === null || weight >= quantityUnits(charge.minimumWeightKg)) &&
    (charge.maximumWeightKg === null || weight < quantityUnits(charge.maximumWeightKg))
  );
}

/**
 * Calculates an immutable fare snapshot under an approved, explicit calculation
 * policy. Distance/weight products round per component/slab to one poisha using
 * the configured rule; aggregation is exact BDT addition after that point.
 */
export function calculateTransportFare(input: {
  policy: TransportPricingPolicy;
  evaluatedAt: string;
  goodsCategory: string;
  vehicleCategory: string;
  distanceKm: string;
  weightKg: string;
}) {
  const evaluatedAt = time.safeParse(input.evaluatedAt);
  const distance = quantitySchema.safeParse(input.distanceKm);
  const weight = quantitySchema.safeParse(input.weightKg);
  if (!evaluatedAt.success || !distance.success || !weight.success)
    throw new Error("Transport fare unavailable");
  const rule = resolveTransportPricingRule(input.policy, input);
  const calculation = input.policy.calculation;
  const distanceFare = applyUnitPricing(rule.distancePricing, distance.data, calculation.rounding);
  const weightFare = applyUnitPricing(rule.weightPricing, weight.data, calculation.rounding);
  const dimensions =
    calculation.dimensionCombination === "SUM"
      ? addBdtMoney(distanceFare, weightFare)
      : compareBdtMoney(distanceFare, weightFare) >= 0
        ? distanceFare
        : weightFare;
  let coreFare = addBdtMoney(rule.baseFare, dimensions);

  const context = {
    policyRevision: input.policy.revision,
    evaluatedAt: evaluatedAt.data,
    goodsCategory: input.goodsCategory,
    vehicleCategory: input.vehicleCategory,
    distanceKm: distance.data,
    weightKg: weight.data,
  };
  const chargeLines = [...rule.deliveryFees, ...rule.additionalCharges]
    .filter((charge) => chargeApplies(charge, context))
    .map((charge) => {
      let amount: BdtMoney;
      switch (charge.calculation.kind) {
        case "FIXED":
          amount = charge.calculation.amount;
          break;
        case "PER_KM":
          amount = multiplyBdtMoneyByQuantity(
            charge.calculation.rate,
            distance.data,
            calculation.rounding,
          );
          break;
        case "PER_KG":
          amount = multiplyBdtMoneyByQuantity(
            charge.calculation.rate,
            weight.data,
            calculation.rounding,
          );
          break;
      }
      return Object.freeze({ code: charge.code, kind: charge.kind, amount });
    });

  let feesTotal: BdtMoney = { amount: "0.00", currency: "BDT" };
  for (const charge of chargeLines) feesTotal = addBdtMoney(feesTotal, charge.amount);
  let total: BdtMoney;
  let minimumFareApplied = false;
  if (calculation.minimumFareBasis === "BASE_AND_DIMENSIONS") {
    if (compareBdtMoney(coreFare, rule.minimumFare) < 0) {
      coreFare = rule.minimumFare;
      minimumFareApplied = true;
    }
    total = addBdtMoney(coreFare, feesTotal);
  } else {
    total = addBdtMoney(coreFare, feesTotal);
    if (compareBdtMoney(total, rule.minimumFare) < 0) {
      total = rule.minimumFare;
      minimumFareApplied = true;
    }
  }

  return Object.freeze({
    policyVersion: input.policy.version,
    policyRevision: input.policy.revision,
    calculationRevision: input.policy.calculationRevision,
    dimensionCombination: calculation.dimensionCombination,
    goodsCategory: input.goodsCategory,
    vehicleCategory: input.vehicleCategory,
    mode: rule.mode,
    evaluatedAt: evaluatedAt.data,
    distanceKm: distance.data,
    weightKg: weight.data,
    baseFare: rule.baseFare,
    distanceFare,
    weightFare,
    dimensions,
    coreFare,
    minimumFareApplied,
    charges: Object.freeze(chargeLines),
    total,
    currency: "BDT" as const,
  });
}
