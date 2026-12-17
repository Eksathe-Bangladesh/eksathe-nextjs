import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { validateBdtMoney, type BdtMoney } from "../domain/logistics-pricing";
import { trackingIdentifierSchema as id } from "../domain/logistics-tracking";

export const gatewayMoney = z.unknown().transform(value=>validateBdtMoney(value));
export const gatewayResultSchema=z.strictObject({
  verified:z.literal(true),reference:id,resourceReference:id,amount:gatewayMoney,
  currency:z.literal("BDT"),status:z.enum(["CONFIRMED","FAILED","PENDING","CANCELLED"]),
  verificationReference:id,verifiedAt:z.iso.datetime({offset:true}),
});
export type GatewayResult=z.output<typeof gatewayResultSchema>;
export const callbackSchema=z.strictObject({eventId:id,paymentReference:id,transactionReference:id,issuedAt:z.iso.datetime({offset:true})});
export type GatewayCallback=z.output<typeof callbackSchema>;
export interface TransportFinanceGateway {
  initiate(input:{paymentReference:string;amount:BdtMoney;methodCode:string;idempotencyKey:string;signal:AbortSignal}):Promise<{
    transactionReference:string;paymentReference:string;checkoutUrl:string|null;
  }>;
  verify(input:{paymentReference:string;transactionReference:string;signal:AbortSignal}):Promise<unknown>;
  cancel?(input:{paymentReference:string;transactionReference:string;signal:AbortSignal}):Promise<unknown>;
  authenticateCallback?(input:{payload:string;signature:string;now:string}):GatewayCallback;
  verifyCollection?(input:{bookingId:string;tripId:string;collectorId:string;reference:string;signal:AbortSignal}):Promise<unknown>;
  verifySettlement?(input:{settlementId:string;providerId:string;reference:string;signal:AbortSignal}):Promise<unknown>;
  verifyRefund?(input:{paymentReference:string;transactionReference:string;reference:string;signal:AbortSignal}):Promise<unknown>;
}
export type TransportGatewayRegistry=Readonly<Record<string,TransportFinanceGateway>>;

/** For adapters whose approved provider contract specifies this exact HMAC envelope.
 * This helper alone is not payment verification: always query the trusted provider.
 */
export function authenticateHmacCallback(input:{payload:string;signature:string;secret:string;now:string;maxAgeSeconds:number}) {
  if(input.secret.length<32 || !/^[a-f0-9]{64}$/i.test(input.signature) || !Number.isInteger(input.maxAgeSeconds) || input.maxAgeSeconds<1 || input.maxAgeSeconds>900)
    throw new Error("Invalid gateway callback");
  const expected=createHmac("sha256",input.secret).update(input.payload).digest();
  if(!timingSafeEqual(expected,Buffer.from(input.signature,"hex")))throw new Error("Invalid gateway callback");
  const event=callbackSchema.parse(JSON.parse(input.payload));
  const age=Date.parse(input.now)-Date.parse(event.issuedAt);
  if(!Number.isFinite(age) || age<0 || age>input.maxAgeSeconds*1000)throw new Error("Expired gateway callback");
  return event;
}

export async function withGatewayTimeout<T>(run:(signal:AbortSignal)=>Promise<T>,milliseconds=5000):Promise<T> {
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([run(controller.signal),new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>{controller.abort();reject(new Error("Gateway unavailable"));},milliseconds);
  })]);}finally{clearTimeout(timer);}
}

// Deliberately empty: approved provider-specific protocols and credentials have
// not been supplied. No mock, generic HTTP protocol or client claim is registered.
export const productionTransportGateways:TransportGatewayRegistry=Object.freeze({});
