import "server-only";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { createTransportFinanceEngine } from "./transport-finance-engine";
import { productionTransportGateways } from "./transport-finance-gateway";

const engine=createTransportFinanceEngine(prisma,productionTransportGateways);
async function authenticated<T>(run:(userId:string)=>Promise<T>) {
  try {
    const session=await auth.api.getSession({headers:await headers()});
    if(!session?.user?.id)return {ok:false as const,code:"UNAUTHENTICATED"};
    return await run(session.user.id);
  }catch{return {ok:false as const,code:"FINANCE_UNAVAILABLE"};}
}
export const executeTransportFinance=(raw:unknown)=>authenticated(userId=>engine.execute(userId,raw));
export const getTransportFinanceWorkspace=()=>authenticated(userId=>engine.workspace(userId));
export const getTransportBookingFinance=(bookingId:string)=>authenticated(userId=>engine.booking(userId,bookingId));
export const getTransportPayment=(paymentId:string)=>authenticated(userId=>engine.payment(userId,paymentId));
