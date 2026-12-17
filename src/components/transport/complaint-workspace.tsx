"use client";

import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type ComplaintRow = {
  id: string;
  reference: string;
  category: string;
  description: string;
  status: string;
  version: number;
  createdAt: string;
  updatedAt: string;
};
type ComplaintDetail = ComplaintRow & {
  history?: Array<Record<string, unknown>>;
};

export function ComplaintWorkspace({
  audience = "customer",
}: {
  audience?: "customer" | "provider" | "operations";
}) {
  const t = useTranslations("transport.complaintWorkspace");
  const [rows, setRows] = useState<ComplaintRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<ComplaintDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [actionText, setActionText] = useState("");
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState(false);
  const [actionSuccess, setActionSuccess] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/transport/complaints", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Complaint unavailable");
        return response.json();
      })
      .then((value) => {
        if (!active) return;
        setRows(Array.isArray(value.complaints) ? value.complaints : []);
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
  }, []);

  const statuses = useMemo(
    () => ["all", ...Array.from(new Set(rows.map((row) => row.status)))],
    [rows],
  );
  const filtered = rows.filter((row) => {
    const matchesQuery =
      query.trim() === "" ||
      row.reference.toLowerCase().includes(query.trim().toLowerCase()) ||
      row.description.toLowerCase().includes(query.trim().toLowerCase());
    return matchesQuery && (status === "all" || row.status === status);
  });
  const selected = rows.find((row) => row.id === selectedId) ?? null;

  useEffect(() => {
    if (!selected) return;
    let active = true;
    Promise.all([
      fetch(`/api/transport/complaints/${encodeURIComponent(selected.id)}`, {
        cache: "no-store",
      }).then(async (response) => {
        if (!response.ok) throw new Error("Detail unavailable");
        return response.json();
      }),
      fetch(`/api/transport/complaints/${encodeURIComponent(selected.id)}/history`, {
        cache: "no-store",
      }).then(async (response) => {
        if (!response.ok) throw new Error("History unavailable");
        return response.json();
      }),
    ])
      .then(([detailValue, historyValue]) => {
        if (!active) return;
        setDetail({
          ...selected,
          ...detailValue.complaint,
          history: Array.isArray(historyValue.history) ? historyValue.history : [],
        });
      })
      .catch(() => {
        if (active) setDetailError(true);
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selected]);

  async function executeOperation(operation: string, textField: "findings" | "resolution" | null) {
    if (!detail) return;
    setActionPending(true);
    setActionError(false);
    setActionSuccess(false);
    const body: Record<string, unknown> = {
      operation,
      expectedVersion: detail.version,
      idempotencyKey: crypto.randomUUID(),
      reason: null,
      investigatorId: null,
      findings: null,
      evidence: [],
      resolutionProposal: null,
    };
    if (textField === "findings") body.findings = actionText.trim();
    if (textField === "resolution") body.resolutionProposal = actionText.trim();
    if (operation === "reject-resolution" || operation === "reopen")
      body.reason = actionText.trim();
    try {
      const response = await fetch(
        `/api/transport/complaints/${encodeURIComponent(detail.id)}/operation`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!response.ok) throw new Error("Operation denied");
      setActionSuccess(true);
      setActionText("");
    } catch {
      setActionError(true);
    } finally {
      setActionPending(false);
    }
  }

  return (
    <div className="mt-3 space-y-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="complaint-search">{t("search")}</Label>
          <Input
            id="complaint-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("searchPlaceholder")}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="complaint-status-filter">{t("status")}</Label>
          <select
            id="complaint-status-filter"
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-9 rounded-lg border px-3 text-sm outline-none focus-visible:ring-3"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            {statuses.map((item) => (
              <option key={item} value={item}>
                {item === "all" ? t("allStatuses") : item}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <p className="text-muted-foreground rounded-lg border p-4 text-sm" aria-busy="true">
          {t("loading")}
        </p>
      ) : error ? (
        <p role="alert" className="text-destructive rounded-lg border p-4 text-sm">
          {t("error")}
        </p>
      ) : filtered.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border border-dashed p-6 text-center text-sm">
          {t("empty")}
        </p>
      ) : (
        <ul className="space-y-2">
          {filtered.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className="hover:bg-muted focus-visible:border-ring focus-visible:ring-ring/50 w-full rounded-lg border p-3 text-left outline-none focus-visible:ring-3"
                onClick={() => {
                  setSelectedId(row.id);
                  setDetailLoading(true);
                  setDetailError(false);
                  setDetail(null);
                }}
                aria-expanded={selectedId === row.id}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-medium">{row.reference}</p>
                    <p className="text-muted-foreground mt-1 line-clamp-2 text-sm">
                      {row.description}
                    </p>
                  </div>
                  <Badge variant="outline">{row.status}</Badge>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}

      {selected ? (
        <article className="rounded-lg border p-4" aria-label={t("detail")}>
          <h3 className="font-semibold">{selected.reference}</h3>
          {detailLoading ? (
            <p className="text-muted-foreground mt-3 text-sm" aria-busy="true">
              {t("loadingDetail")}
            </p>
          ) : detailError ? (
            <p role="alert" className="text-destructive mt-3 text-sm">
              {t("detailError")}
            </p>
          ) : detail ? (
            <>
              <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">{t("category")}</dt>
                  <dd>{detail.category}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("status")}</dt>
                  <dd>{detail.status}</dd>
                </div>
                {detail.description ? (
                  <div className="sm:col-span-2">
                    <dt className="text-muted-foreground">{t("description")}</dt>
                    <dd className="mt-1">{detail.description}</dd>
                  </div>
                ) : null}
              </dl>
              <div className="mt-4 border-t pt-4">
                <h4 className="font-medium">{t("history")}</h4>
                {detail.history?.length ? (
                  <ol className="mt-2 space-y-2">
                    {detail.history.map((event, index) => (
                      <li key={`${String(event.sequence)}-${index}`} className="text-sm">
                        <span className="font-medium">
                          {typeof event.operation === "string"
                            ? event.operation
                            : typeof event.status === "string"
                              ? event.status
                              : typeof event.category === "string"
                                ? event.category
                                : "registered"}
                        </span>
                        <span className="text-muted-foreground ml-2">
                          {typeof event.recordedAt === "string" ? event.recordedAt : ""}
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-muted-foreground mt-2 text-sm">{t("historyEmpty")}</p>
                )}
              </div>

              {audience === "provider" ? (
                <div className="mt-4 border-t pt-4">
                  <Label htmlFor="provider-complaint-response">{t("providerResponse")}</Label>
                  <Textarea
                    id="provider-complaint-response"
                    value={actionText}
                    onChange={(event) => setActionText(event.target.value)}
                    className="mt-2"
                  />
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={actionPending || actionText.trim().length === 0}
                      onClick={() => executeOperation("record-findings", "findings")}
                    >
                      {t("submitFindings")}
                    </Button>
                    <Button
                      type="button"
                      disabled={actionPending || actionText.trim().length === 0}
                      onClick={() => executeOperation("propose-resolution", "resolution")}
                    >
                      {t("proposeResolution")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {audience === "operations" ? (
                <div className="mt-4 border-t pt-4">
                  <Label htmlFor="operations-complaint-review">{t("operationsReview")}</Label>
                  <Textarea
                    id="operations-complaint-review"
                    value={actionText}
                    onChange={(event) => setActionText(event.target.value)}
                    className="mt-2"
                  />
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={actionPending}
                      onClick={() => executeOperation("review", null)}
                    >
                      {t("review")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={actionPending}
                      onClick={() => executeOperation("approve-resolution", null)}
                    >
                      {t("approveResolution")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={actionPending}
                      onClick={() => executeOperation("reject-resolution", null)}
                    >
                      {t("rejectResolution")}
                    </Button>
                    <Button
                      type="button"
                      disabled={actionPending}
                      onClick={() => executeOperation("close", null)}
                    >
                      {t("close")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {actionError ? (
                <p role="alert" className="text-destructive mt-3 text-sm">
                  {t("actionError")}
                </p>
              ) : null}
              {actionSuccess ? (
                <p role="status" className="mt-3 text-sm text-emerald-700">
                  {t("actionSuccess")}
                </p>
              ) : null}
            </>
          ) : null}
        </article>
      ) : null}
    </div>
  );
}
