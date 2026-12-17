"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

import { DeliveryEvidenceWorkspace } from "./delivery-evidence-workspace";

type Association = {
  id: string;
  userId: string;
  driverRecordId: string;
  status: string;
  version: number;
};
type Assignment = {
  bookingId?: string;
  tripId: string;
  bookingReference: string;
  status: string;
  version: number;
  journey: unknown;
};

export function DriverWorkspace({
  mode,
  driverRecords = [],
  initialAssociations,
  initialAreas,
  initialAssignments,
}: {
  mode: "provider" | "driver";
  driverRecords?: Array<{ id: string; version: number }>;
  initialAssociations?: Association[];
  initialAreas?: Array<{ id: string; district: string; active: boolean }>;
  initialAssignments?: Assignment[];
}) {
  const t = useTranslations("transport.driverWorkspace");
  const [loading, setLoading] = useState(
    !(initialAssociations || initialAreas || initialAssignments),
  );
  const [error, setError] = useState(false);
  const [associations, setAssociations] = useState<Association[]>(initialAssociations ?? []);
  const [assignments, setAssignments] = useState<Assignment[]>(initialAssignments ?? []);
  const [areas, setAreas] = useState<Array<{ id: string; district: string; active: boolean }>>(
    initialAreas ?? [],
  );
  const [district, setDistrict] = useState("");
  const [upazila, setUpazila] = useState("");
  const [driverRecordId, setDriverRecordId] = useState(driverRecords[0]?.id ?? "");
  const [userId, setUserId] = useState("");
  const [pending, setPending] = useState(false);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    let active = true;
    const requests =
      mode === "provider"
        ? [
            fetch("/api/transport/drivers/associations", { cache: "no-store" }),
            fetch("/api/transport/service-areas", { cache: "no-store" }),
          ]
        : [fetch("/api/transport/drivers/assignments", { cache: "no-store" })];
    Promise.all(requests)
      .then(async (responses) => {
        const values = await Promise.all(
          responses.map(async (response) => {
            if (!response.ok) throw new Error("Unavailable");
            return response.json();
          }),
        );
        if (!active) return;
        if (mode === "provider") {
          setAssociations(Array.isArray(values[0].associations) ? values[0].associations : []);
          setAreas(
            Array.isArray(values[1].providerAreas)
              ? values[1].providerAreas.map(
                  (row: { id: string; district: string; active: boolean }) => row,
                )
              : [],
          );
        } else {
          setAssignments(Array.isArray(values[0].assignments) ? values[0].assignments : []);
        }
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode]);

  async function mutateAssociation(
    action: "establish" | "activate" | "revoke",
    association?: Association,
  ) {
    setPending(true);
    setError(false);
    setSuccess(false);
    try {
      const response = await fetch("/api/transport/drivers/associations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action,
          driverRecordId: association?.driverRecordId ?? driverRecordId,
          userId: association?.userId ?? userId,
          expectedVersion: association?.version ?? 0,
          idempotencyKey: crypto.randomUUID(),
          reason: action === "revoke" ? "Provider-authorized revocation" : null,
        }),
      });
      if (!response.ok) throw new Error("Mutation unavailable");
      setSuccess(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  async function addServiceArea(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(false);
    setSuccess(false);
    try {
      const response = await fetch("/api/transport/service-areas", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          district,
          upazila: upazila.trim() || null,
          active: true,
          expectedVersion: 0,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      if (!response.ok) throw new Error("Mutation unavailable");
      setSuccess(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  if (loading)
    return (
      <p className="text-muted-foreground text-sm" aria-busy="true">
        {t("loading")}
      </p>
    );
  if (error)
    return (
      <p role="alert" className="text-destructive text-sm">
        {t("error")}
      </p>
    );

  if (mode === "driver")
    return (
      <div className="space-y-3">
        {assignments.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("noAssignments")}</p>
        ) : (
          <ul className="space-y-2">
            {assignments.map((assignment) => (
              <li key={assignment.tripId} className="rounded-lg border p-3 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="font-medium">{assignment.bookingReference}</p>
                    <p className="text-muted-foreground">{assignment.tripId}</p>
                  </div>
                  <Badge variant="outline">{assignment.status}</Badge>
                </div>
                {assignment.bookingId ? (
                  <DeliveryEvidenceWorkspace
                    bookingId={assignment.bookingId}
                    tripId={assignment.tripId}
                    tripVersion={assignment.version}
                    audience="driver"
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    );

  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="association-driver">{t("driverRecord")}</Label>
          <NativeSelect
            id="association-driver"
            value={driverRecordId}
            onChange={(event) => setDriverRecordId(event.target.value)}
          >
            {driverRecords.map((record) => (
              <NativeSelectOption key={record.id} value={record.id}>
                {record.id} · v{record.version}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="association-user">{t("userId")}</Label>
          <Input
            id="association-user"
            value={userId}
            onChange={(event) => setUserId(event.target.value)}
          />
        </div>
      </div>
      <Button
        type="button"
        disabled={pending || !driverRecordId || !userId}
        onClick={() => mutateAssociation("establish")}
      >
        {t("establish")}
      </Button>

      {associations.length ? (
        <ul className="space-y-2">
          {associations.map((association) => (
            <li
              key={association.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
            >
              <div className="text-sm">
                <p className="font-medium">{association.driverRecordId}</p>
                <p className="text-muted-foreground">{association.userId}</p>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="outline">{association.status}</Badge>
                {association.status === "PENDING" ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => mutateAssociation("activate", association)}
                  >
                    {t("activate")}
                  </Button>
                ) : association.status === "ACTIVE" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => mutateAssociation("revoke", association)}
                  >
                    {t("revoke")}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground text-sm">{t("noAssociations")}</p>
      )}

      <form
        className="grid gap-3 border-t pt-4 md:grid-cols-[1fr_1fr_auto] md:items-end"
        onSubmit={addServiceArea}
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor="service-district">{t("district")}</Label>
          <Input
            id="service-district"
            value={district}
            onChange={(event) => setDistrict(event.target.value)}
            required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="service-upazila">{t("upazila")}</Label>
          <Input
            id="service-upazila"
            value={upazila}
            onChange={(event) => setUpazila(event.target.value)}
          />
        </div>
        <Button type="submit" disabled={pending || !district}>
          {t("addArea")}
        </Button>
      </form>
      {areas.length ? (
        <ul className="flex flex-wrap gap-2">
          {areas.map((area) => (
            <li key={area.id}>
              <Badge variant={area.active ? "outline" : "secondary"}>{area.district}</Badge>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground text-sm">{t("noAreas")}</p>
      )}
      {success ? (
        <p role="status" className="text-sm text-emerald-700">
          {t("success")}
        </p>
      ) : null}
    </div>
  );
}
