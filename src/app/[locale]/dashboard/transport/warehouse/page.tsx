import { Suspense } from "react";

import { WarehouseWorkspace } from "@/components/transport/warehouse-workspace";
import { requireUser } from "@/lib/dal";

async function Workspace() {
  await requireUser("/dashboard/transport/warehouse");
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8">
      <WarehouseWorkspace />
    </main>
  );
}
export default function WarehousePage() {
  return (
    <Suspense fallback={<main className="p-8" aria-busy="true" />}>
      <Workspace />
    </Suspense>
  );
}
