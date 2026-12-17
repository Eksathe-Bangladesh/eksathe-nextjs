"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { HandoverState } from "@/lib/application/logistics-handover";

type Row = {
  id: string;
  reference: string;
  version: number;
  status: string;
  details?: HandoverState;
  history: Array<{ sequence: number; action: string; status: string; recordedAt: string }>;
};
export type WarehouseWorkspaceData = {
  handovers: Row[];
  bookings: Array<{ bookingId: string; tripId: string; locationId: string; scheduledAt: string }>;
  assignments: Array<{ warehouseId: string; storageLocationIds: string[]; custodianIds: string[] }>;
  conditions: string[];
  packagingConditions: string[];
  inspectionOutcomes: string[];
  rules: Array<{ action: string; from: string }>;
};
type Action = "create" | "inspect" | "confirm" | "receive" | "transfer" | "acknowledge";

export function WarehouseWorkspace({ initialData }: { initialData?: WarehouseWorkspaceData } = {}) {
  const t = useTranslations("transport.warehouse");
  const [data, setData] = useState<WarehouseWorkspaceData | null>(initialData ?? null);
  const [error, setError] = useState(false),
    [pending, setPending] = useState(false),
    [success, setSuccess] = useState(false);
  const [selected, setSelected] = useState("");
  const [action, setAction] = useState<Action>("create");
  const current = data?.handovers.find((h) => h.id === selected);
  const details = current?.details;
  async function refresh() {
    const response = await fetch("/api/transport/warehouse", { cache: "no-store" });
    if (!response.ok) throw new Error("Unavailable");
    setData((await response.json()) as WarehouseWorkspaceData);
  }
  useEffect(() => {
    let active = true;
    fetch("/api/transport/warehouse", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unavailable");
        const value = (await response.json()) as WarehouseWorkspaceData;
        if (active) setData(value);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, []);
  const actions: Action[] = selected
    ? (["inspect", "confirm", "receive", "transfer", "acknowledge"] as const).filter((a) =>
        data?.rules.some((r) => r.action === a && r.from === current?.status),
      )
    : ["create"];
  const activeAction = actions.includes(action) ? action : actions[0];
  async function submit(event: React.FormEvent<HTMLFormElement>, now: string) {
    event.preventDefault();
    if (!data || !activeAction) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => {
      const entry = form.get(name);
      return typeof entry === "string" ? entry : "";
    };
    let payload: unknown;
    if (activeAction === "create") {
      const booking = data.bookings.find((b) => b.tripId === value("trip"));
      if (!booking) return;
      payload = {
        ...booking,
        shipmentId: null,
        actualAt: new Date(value("actualAt")).toISOString(),
        goodsDescription: value("goods"),
        unit: value("unit"),
        expectedQuantity: value("expected"),
        collectedQuantity: value("collected"),
        weightKg: null,
        volumeM3: null,
        condition: value("condition"),
        notes: value("notes") || null,
      };
    } else if (!details) return;
    else if (activeAction === "inspect")
      payload = {
        warehouseId: value("warehouse"),
        expectedQuantity: details.pickup.collectedQuantity,
        receivedQuantity: value("received"),
        visibleDamage: form.get("damage") === "on",
        packagingCondition: value("packaging"),
        condition: value("condition"),
        outcome: value("outcome"),
        notes: value("notes") || null,
        inspectedAt: now,
      };
    else if (activeAction === "confirm") payload = { confirmedAt: now };
    else if (activeAction === "receive") {
      const inspection = details.inspections.find((i) => i.id === value("inspection"));
      if (!inspection) return;
      payload = {
        warehouseId: inspection.warehouseId,
        storageLocationId: value("storage"),
        inspectionId: inspection.id,
        arrivedAt: new Date(value("arrivedAt")).toISOString(),
        receivedQuantity: inspection.receivedQuantity,
        acceptedQuantity: value("accepted"),
        rejectedQuantity: value("rejected"),
        condition: inspection.condition,
        notes: value("notes") || null,
      };
    } else if (activeAction === "transfer")
      payload = {
        previousCustodianId: details.custodianId,
        newCustodianId: value("custodian"),
        quantity: details.pickup.collectedQuantity,
        condition: value("condition"),
        transferredAt: now,
        reason: value("reason"),
        receivingId: value("receiving") || null,
      };
    else payload = { transferId: details.pendingTransferId, acknowledgedAt: now };
    setPending(true);
    setError(false);
    setSuccess(false);
    try {
      const base = selected
        ? `/api/transport/warehouse/${encodeURIComponent(selected)}`
        : "/api/transport/warehouse";
      const body =
        activeAction === "receive"
          ? {
              expectedVersion: current?.version,
              idempotencyKey: crypto.randomUUID(),
              data: payload,
            }
          : {
              action: activeAction,
              expectedVersion: current?.version ?? 0,
              idempotencyKey: crypto.randomUUID(),
              data: payload,
              proofs: [],
              ...(!selected ? { pickupId: null } : {}),
            };
      const response = await fetch(base + (activeAction === "receive" ? "/receiving" : ""), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error("Unavailable");
      const result = await response.json();
      await refresh();
      setSelected(result.pickup.pickupId);
      setSuccess(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  const input = (name: string, label: string, type = "text", required = true) => (
    <div className="grid gap-2" key={name}>
      <Label htmlFor={`warehouse-${name}`}>{label}</Label>
      <Input id={`warehouse-${name}`} name={name} type={type} required={required} />
    </div>
  );
  const select = (name: string, label: string, values: string[]) => (
    <div className="grid gap-2" key={name}>
      <Label htmlFor={`warehouse-${name}`}>{label}</Label>
      <NativeSelect id={`warehouse-${name}`} name={name} required>
        {values.map((v) => (
          <NativeSelectOption key={v} value={v}>
            {v || t("none")}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
  return (
    <section className="space-y-4">
      <h2 className="text-xl font-semibold">{t("title")}</h2>
      <p className="text-muted-foreground text-sm">{t("description")}</p>
      {error ? (
        <p role="alert" className="text-destructive">
          {t("error")}
        </p>
      ) : null}
      {success ? <p role="status">{t("success")}</p> : null}
      {!data ? (
        <Button
          type="button"
          onClick={() => {
            setError(false);
            void refresh().catch(() => setError(true));
          }}
        >
          {t("reload")}
        </Button>
      ) : (
        <>
          <div className="grid gap-2">
            <Label htmlFor="warehouse-record">{t("record")}</Label>
            <NativeSelect
              id="warehouse-record"
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                setAction(e.target.value ? "inspect" : "create");
                setSuccess(false);
              }}
            >
              <NativeSelectOption value="">{t("create")}</NativeSelectOption>
              {data.handovers.map((h) => (
                <NativeSelectOption key={h.id} value={h.id}>
                  {h.reference} · {h.status}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {data.bookings.length === 0 ? <p>{t("empty")}</p> : null}
          {current ? (
            <div className="rounded-lg border p-4">
              <p>
                {current.reference} · {current.status}
              </p>
              <p>
                {t("quantities", {
                  expected: details?.pickup.expectedQuantity ?? "",
                  received: details?.pickup.collectedQuantity ?? "",
                })}
              </p>
              <ol className="mt-2 space-y-1">
                {current.history.map((h) => (
                  <li key={h.sequence}>
                    {h.sequence}. {h.action} · {h.status} ·{" "}
                    <time dateTime={h.recordedAt}>{h.recordedAt}</time>
                  </li>
                ))}
              </ol>
              {details?.receivings.map((r) => (
                <p key={r.id}>
                  {r.warehouseId}:{" "}
                  {t("receivedSummary", {
                    accepted: r.acceptedQuantity,
                    rejected: r.rejectedQuantity,
                    condition: r.condition,
                  })}
                </p>
              ))}
            </div>
          ) : null}
          {actions.length ? (
            <form
              key={`${selected}:${current?.version}:${activeAction}`}
              onSubmit={(event) => {
                // DOM timestamps are relative to the page time origin; older
                // browsers may supply an epoch timestamp directly.
                const timestamp =
                  event.timeStamp > 1e12
                    ? event.timeStamp
                    : performance.timeOrigin + event.timeStamp;
                void submit(event, new Date(timestamp).toISOString());
              }}
              className="grid gap-4 rounded-lg border p-4 md:grid-cols-2"
            >
              <div className="grid gap-2">
                <Label htmlFor="warehouse-action">{t("action")}</Label>
                <NativeSelect
                  id="warehouse-action"
                  value={activeAction}
                  onChange={(e) => setAction(e.target.value as Action)}
                >
                  {actions.map((a) => (
                    <NativeSelectOption key={a} value={a}>
                      {t(`actions.${a}`)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              {activeAction === "create" ? (
                <>
                  {select(
                    "trip",
                    t("trip"),
                    data.bookings.map((b) => b.tripId),
                  )}
                  {input("actualAt", t("actualAt"), "datetime-local")}
                  {input("goods", t("goods"))}
                  {input("unit", t("unit"))}
                  {input("expected", t("expected"))}
                  {input("collected", t("collected"))}
                </>
              ) : null}
              {activeAction === "inspect" ? (
                <>
                  {select("warehouse", t("warehouse"), [
                    ...new Set(data.assignments.map((a) => a.warehouseId)),
                  ])}
                  {input("received", t("received"))}
                  {select("packaging", t("packaging"), data.packagingConditions)}
                  {select("outcome", t("outcome"), data.inspectionOutcomes)}
                  <Label>
                    <input type="checkbox" name="damage" /> {t("damage")}
                  </Label>
                </>
              ) : null}
              {activeAction === "receive" ? (
                <>
                  {select(
                    "inspection",
                    t("inspection"),
                    details?.inspections.filter((i) => i.warehouseId).map((i) => i.id) ?? [],
                  )}
                  {select("storage", t("storage"), [
                    ...new Set(data.assignments.flatMap((a) => a.storageLocationIds)),
                  ])}
                  {input("arrivedAt", t("arrivedAt"), "datetime-local")}
                  {input("accepted", t("accepted"))}
                  {input("rejected", t("rejected"))}
                </>
              ) : null}
              {activeAction === "transfer" ? (
                <>
                  {select(
                    "custodian",
                    t("custodian"),
                    [...new Set(data.assignments.flatMap((a) => a.custodianIds))].filter(
                      (c) => c !== details?.custodianId,
                    ),
                  )}
                  {select("receiving", t("receiving"), [
                    "",
                    ...(details?.receivings.map((r) => r.id) ?? []),
                  ])}
                  {input("reason", t("reason"))}
                </>
              ) : null}
              {["create", "inspect", "transfer"].includes(activeAction)
                ? select("condition", t("condition"), data.conditions)
                : null}
              {["create", "inspect", "receive"].includes(activeAction)
                ? input("notes", t("notes"), "text", false)
                : null}
              <Button type="submit" disabled={pending || (!selected && !data.bookings.length)}>
                {pending ? t("saving") : t("save")}
              </Button>
            </form>
          ) : (
            <p>{t("unsupported")}</p>
          )}
        </>
      )}
    </section>
  );
}
