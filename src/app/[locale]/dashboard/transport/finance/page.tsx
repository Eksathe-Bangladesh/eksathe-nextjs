import { Suspense } from "react";
import { TransportFinanceWorkspace } from "@/components/transport/transport-finance-workspace";
import { requireUser } from "@/lib/dal";

async function Workspace(){await requireUser("/dashboard/transport/finance");return <main className="mx-auto w-full max-w-6xl px-4 py-8"><TransportFinanceWorkspace/></main>;}
export default function FinancePage(){return <Suspense fallback={<main className="p-8" aria-busy="true"/>}><Workspace/></Suspense>;}
