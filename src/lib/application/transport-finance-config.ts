import { z } from "zod";
import { trackingIdentifierSchema as id } from "../domain/logistics-tracking";
import { calculateBdtPercentage, validateBdtMoney, type BdtMoney } from "../domain/logistics-pricing";
import { validateTransportCommissionPolicy } from "../domain/transport-pricing-finance";
import { transportPaymentMethodPolicySchema } from "./transport-payments";

const time=z.iso.datetime({offset:true});
export const transportFinanceConfigSchema=z.strictObject({
  approval:z.literal("approved"),revision:id,effectiveFrom:time,effectiveUntil:time.nullable(),
  eligibleBookingStatuses:z.array(id).min(1),paymentExpirySeconds:z.number().int().min(60).max(86400),
  methods:transportPaymentMethodPolicySchema,
  gateways:z.array(z.strictObject({methodCode:id,adapter:id,checkoutOrigins:z.array(z.url()).max(10)})).max(100),
  commission:z.strictObject({policy:z.unknown(),approval:z.unknown()}),
  cod:z.strictObject({approved:z.literal(true),revision:id,adapter:id,allowDiscrepancies:z.boolean()}).nullable(),
  settlement:z.strictObject({approved:z.literal(true),revision:id,adapter:id,allowPartial:z.literal(false),
    eligibleCollectionStatuses:z.array(z.literal("COLLECTED")).min(1),periodStart:time,periodEnd:time}).nullable(),
  refund:z.strictObject({approved:z.literal(true),revision:id,adapter:id,mode:z.literal("FULL_UNSETTLED"),reverseCommission:z.literal(true),eligibleBookingStatuses:z.array(id).min(1)}).nullable(),
}).superRefine((c,ctx)=>{
  if(c.effectiveUntil!==null && c.effectiveUntil<=c.effectiveFrom)ctx.addIssue({code:"custom",message:"Invalid policy interval"});
  if(new Set(c.gateways.map(g=>g.methodCode)).size!==c.gateways.length)ctx.addIssue({code:"custom",message:"Duplicate gateway method"});
  if(c.settlement && c.settlement.periodEnd<=c.settlement.periodStart)ctx.addIssue({code:"custom",message:"Invalid settlement period"});
});
export type TransportFinanceConfig=z.output<typeof transportFinanceConfigSchema>;
export function transportCommission(config:TransportFinanceConfig,total:BdtMoney,pricingRevision:string,now:string) {
  const policy=validateTransportCommissionPolicy(config.commission.policy,config.commission.approval,now);
  // Other bases require a versioned quote-line-to-fare adapter; never guess it.
  if(policy.basis!=="FARE_TOTAL" || policy.pricingPolicyRevision!==pricingRevision)throw new Error("Commission policy unavailable");
  const amount=policy.method.kind==="FIXED"?policy.method.amount:calculateBdtPercentage(total,policy.method.basisPoints,policy.rounding);
  return {amount,revision:policy.revision};
}
export const zeroBdt=()=>validateBdtMoney({amount:"0",currency:"BDT"});
export const financeKey=z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/);
const version=z.number().int().positive().max(2147483646);
const reason=z.string().trim().min(1).max(1000);
export const financeCommandSchema=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("INITIATE_PAYMENT"),bookingId:id,methodCode:id,idempotencyKey:financeKey}),
  z.strictObject({action:z.literal("VERIFY_PAYMENT"),paymentId:id,expectedVersion:version,idempotencyKey:financeKey,
    callback:z.strictObject({payload:z.string().min(1).max(4096),signature:z.string().min(1).max(1024)}).optional()}),
  z.strictObject({action:z.literal("CANCEL_PAYMENT"),paymentId:id,expectedVersion:version,idempotencyKey:financeKey,reason}),
  z.strictObject({action:z.literal("COLLECT_COD"),bookingId:id,collectionReference:id,idempotencyKey:financeKey}),
  z.strictObject({action:z.literal("PREPARE_SETTLEMENT"),providerId:id,collectionIds:z.array(id).min(1).max(100),idempotencyKey:financeKey}),
  z.strictObject({action:z.literal("VERIFY_SETTLEMENT"),settlementId:id,reference:id,expectedVersion:version,idempotencyKey:financeKey}),
  z.strictObject({action:z.literal("RECONCILE"),bookingId:id,idempotencyKey:financeKey}),
  z.strictObject({action:z.literal("REPORT_DISCREPANCY"),bookingId:id,reason,idempotencyKey:financeKey}),
  z.strictObject({action:z.literal("RESOLVE_DISCREPANCY"),discrepancyId:id,expectedVersion:version,reason,idempotencyKey:financeKey}),
  z.strictObject({action:z.literal("VERIFY_REFUND"),paymentId:id,reference:id,reason,idempotencyKey:financeKey}),
]);
export type TransportFinanceCommand=z.output<typeof financeCommandSchema>;
