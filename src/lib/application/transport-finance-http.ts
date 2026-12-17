import { z } from "zod";
import { executeTransportFinance } from "./transport-finance-server";
import { handleTransportMutation, transportErrorStatus } from "./transport-http";
import type { TransportFinanceCommand } from "./transport-finance-config";

export function financeResponse<T extends {ok:boolean;code?:string}>(result:T) {
  return Response.json(result,{status:result.ok?200:transportErrorStatus(result.code),headers:{"Cache-Control":"private, no-store"}});
}
export function financeMutation(request:Request,action:TransportFinanceCommand["action"],scope:Record<string,string>={}) {
  return handleTransportMutation(request,async raw=>{
    const input=z.record(z.string(),z.unknown()).safeParse(raw);
    if(!input.success || "action" in input.data || Object.keys(scope).some(key=>key in input.data))return {ok:false,code:"INVALID_INPUT"};
    return executeTransportFinance({...input.data,...scope,action});
  });
}
