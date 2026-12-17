"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type BookingRow = {
  id: string;
  reference: string;
  status: string;
  trip: unknown;
  providerId: string;
};

export function TransportBookingsTable({ bookings }: { bookings: BookingRow[] }) {
  const t = useTranslations("transport.list");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");

  const statuses = useMemo(
    () => ["all", ...Array.from(new Set(bookings.map((booking) => booking.status)))],
    [bookings],
  );
  const filtered = bookings.filter((booking) => {
    const matchesQuery =
      query.trim() === "" ||
      booking.reference.toLowerCase().includes(query.trim().toLowerCase()) ||
      booking.id.toLowerCase().includes(query.trim().toLowerCase());
    const matchesStatus = status === "all" || booking.status === status;
    return matchesQuery && matchesStatus;
  });

  return (
    <div className="min-w-0 space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium" htmlFor="transport-booking-search">
            {t("search")}
          </label>
          <Input
            id="transport-booking-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("searchPlaceholder")}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium" htmlFor="transport-status-filter">
            {t("status")}
          </label>
          <select
            id="transport-status-filter"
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

      {filtered.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border border-dashed p-6 text-center text-sm">
          {t("empty")}
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("reference")}</TableHead>
              <TableHead>{t("status")}</TableHead>
              <TableHead>{t("trip")}</TableHead>
              <TableHead className="text-right">{t("details")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((booking) => {
              const tripStatus =
                booking.trip && typeof booking.trip === "object"
                  ? typeof (booking.trip as { status?: unknown }).status === "string"
                    ? (booking.trip as { status: string }).status
                    : ""
                  : "";
              return (
                <TableRow key={booking.id}>
                  <TableCell className="font-medium">{booking.reference}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{booking.status}</Badge>
                  </TableCell>
                  <TableCell>{tripStatus || t("notCreated")}</TableCell>
                  <TableCell className="text-right">
                    <a
                      className="text-primary underline underline-offset-4"
                      href={`/api/transport/bookings/${booking.id}`}
                    >
                      {t("open")}
                    </a>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
