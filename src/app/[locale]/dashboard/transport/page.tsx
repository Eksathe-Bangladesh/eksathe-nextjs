import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";

import { markTransportNotificationReadAction } from "@/app/actions/transport-notifications";
import { AssignmentManagementForm } from "@/components/transport/assignment-management-form";
import { ComplaintForm } from "@/components/transport/complaint-form";
import { ComplaintWorkspace } from "@/components/transport/complaint-workspace";
import { DeliveryEvidenceWorkspace } from "@/components/transport/delivery-evidence-workspace";
import { DriverWorkspace } from "@/components/transport/driver-workspace";
import { FinanceSummary } from "@/components/transport/finance-summary";
import { FleetRegistrationForm } from "@/components/transport/fleet-registration-form";
import { ProviderQuoteForm } from "@/components/transport/provider-quote-form";
import { QuoteAcceptForm } from "@/components/transport/quote-accept-form";
import { QuoteRequestForm } from "@/components/transport/quote-request-form";
import { QuoteReviewForm } from "@/components/transport/quote-review-form";
import { TransportBookingForm } from "@/components/transport/transport-booking-form";
import { TransportBookingsTable } from "@/components/transport/transport-bookings-table";
import { TripProgressForm } from "@/components/transport/trip-progress-form";
import { Link } from "@/i18n/navigation";
import { listTransportBookingsForActor } from "@/lib/application/transport-booking-server";
import { listTransportQuotesForActor } from "@/lib/application/transport-quotes-server";
import { requireUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";

type QuoteStatus =
  | "REQUESTED"
  | "ESTIMATED"
  | "SUBMITTED"
  | "APPROVED"
  | "REJECTED"
  | "ACCEPTED"
  | "EXPIRED";

const statusToken = {
  REQUESTED: "requested",
  ESTIMATED: "estimated",
  SUBMITTED: "submitted",
  APPROVED: "approved",
  REJECTED: "rejected",
  ACCEPTED: "accepted",
  EXPIRED: "expired",
} as const satisfies Record<QuoteStatus, string>;

async function TransportWorkspace() {
  const user = await requireUser("/dashboard/transport");
  const t = await getTranslations("transport");
  const formatter = await getFormatter();

  const provider = await prisma.providerProfile.findUnique({
    where: { userId: user.id },
    select: { id: true },
  });
  const operationsGrant = await prisma.staffGrant.findFirst({
    where: { userId: user.id, permission: "OPERATIONS" },
    select: { id: true, scopeKey: true },
  });
  const isOperations =
    (user as { role?: string }).role === "super_admin" || Boolean(operationsGrant);

  const bookingsResult = await listTransportBookingsForActor();
  const bookings = bookingsResult.ok ? bookingsResult.bookings : [];
  const unreadNotifications = await prisma.notification.count({
    where: { userId: user.id, readAt: null },
  });
  const recentNotifications = await prisma.notification.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    take: 5,
    include: { translations: true },
  });
  const locale = await getLocale();
  const financialIds = bookings.map((booking) => booking.id);
  const [persistedPayments, persistedCod] = financialIds.length
    ? await Promise.all([
        prisma.transportPaymentRecord.findMany({
          where: { bookingId: { in: financialIds } },
          select: { bookingId: true, status: true },
        }),
        prisma.transportCodCollectionRecord.findMany({
          where: { bookingId: { in: financialIds } },
          select: { bookingId: true, status: true },
        }),
      ])
    : [[], []];

  const fleet = provider
    ? await prisma.transportFleetRecord.findMany({
        where: { providerId: provider.id },
        select: { id: true, kind: true, version: true },
        orderBy: { updatedAt: "desc" },
        take: 50,
      })
    : [];
  const listings = await prisma.marketplaceListing.findMany({
    where: {
      isPublished: true,
      archivedAt: null,
      moderationStatus: "APPROVED",
      sectorSlug: { in: ["logistics-delivery", "transport-vehicle-services"] },
      kind: {
        in: ["DELIVERY_SERVICE", "FREIGHT_TRANSPORT", "VEHICLE_RENTAL", "PRIVATE_VEHICLE_CHARTER"],
      },
      provider: { status: "APPROVED" },
    },
    select: {
      id: true,
      category: true,
      district: true,
      kind: true,
      vehicleDetails: {
        select: { vehicleClass: true, passengerCapacity: true },
      },
    },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });

  const quotesResult = await listTransportQuotesForActor();
  const quotes = quotesResult.ok ? quotesResult.quotes : [];
  const bookingReferences = new Map(bookings.map((booking) => [booking.id, booking.reference]));
  const customerBookings = bookings
    .filter(
      (booking) =>
        booking.customerId === user.id && ["open", "quoted"].includes(booking.status ?? ""),
    )
    .map((booking) => ({ id: booking.id, reference: booking.reference }));

  const money = (value: string) =>
    formatter.number(Number(value), {
      style: "currency",
      currency: "BDT",
      currencyDisplay: "narrowSymbol",
      maximumFractionDigits: 2,
    });

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8">
      <header>
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-muted-foreground mt-1">{t("subtitle")}</p>
      </header>

      <Link href="/dashboard/transport/finance" className="text-primary underline">
        {t("payments.title")}
      </Link>
      <Link href="/dashboard/transport/warehouse" className="text-primary underline">
        {t("warehouse.title")}
      </Link>

      <nav
        aria-label={t("integration.title")}
        className="flex flex-wrap items-center gap-3 text-sm"
      >
        <span className="text-muted-foreground font-medium">{t("integration.title")}:</span>
        <Link href="/dashboard/ecommerce/orders" className="text-primary underline">
          {t("integration.orders")}
        </Link>
        <Link href="/dashboard/agriculture" className="text-primary underline">
          {t("integration.agriculture")}
        </Link>
        <Link href="/dashboard/ecommerce/notifications" className="text-primary underline">
          {t("integration.notifications")}
          {unreadNotifications > 0 ? (
            <span className="bg-primary text-primary-foreground ml-2 inline-flex rounded-full px-2 py-0.5 text-xs font-semibold">
              {t("integration.unread", { count: unreadNotifications })}
            </span>
          ) : null}
        </Link>
      </nav>

      <section className="rounded-xl border p-4" aria-label={t("integration.notifications")}>
        <h2 className="font-semibold">{t("integration.recentNotifications")}</h2>
        {recentNotifications.length === 0 ? (
          <p className="text-muted-foreground mt-2 text-sm">{t("integration.noNotifications")}</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {recentNotifications.map((notification) => {
              const localized =
                notification.translations.find((row) => row.locale === locale) ??
                notification.translations[0];
              const title =
                localized?.title ??
                (notification.href === "/dashboard/transport/finance"
                  ? t("payments.title")
                  : t("integration.notifications"));
              return (
                <li
                  key={notification.id}
                  className="flex items-center justify-between gap-3 text-sm"
                >
                  <span className={notification.readAt ? "text-muted-foreground" : "font-medium"}>
                    {title}
                  </span>
                  {notification.readAt ? null : (
                    <>
                      <span className="bg-primary text-primary-foreground inline-flex rounded-full px-2 py-0.5 text-xs font-semibold">
                        {t("integration.unreadLabel")}
                      </span>
                      <form action={markTransportNotificationReadAction} className="ml-2">
                        <input type="hidden" name="notificationId" value={notification.id} />
                        <button
                          type="submit"
                          aria-label={`${t("integration.markRead")}: ${title}`}
                          className="text-primary text-xs font-medium underline"
                        >
                          {t("integration.markRead")}
                        </button>
                      </form>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label={t("summary.title")}>
        {[
          { label: t("summary.bookings"), value: bookings.length },
          { label: t("summary.trips"), value: bookings.filter((booking) => booking.trip).length },
          { label: t("summary.quotes"), value: quotes.length },
          { label: t("summary.fleet"), value: provider ? fleet.length : 0 },
        ].map((item) => (
          <div key={item.label} className="bg-card rounded-xl border p-4">
            <p className="text-muted-foreground text-sm">{item.label}</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums">{item.value}</p>
          </div>
        ))}
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="min-w-0 rounded-xl border p-4">
          <h2 className="font-semibold">{t("recentBookings")}</h2>
          <div className="mt-3">
            <TransportBookingsTable
              bookings={bookings.map((booking) => ({
                id: booking.id,
                reference: booking.reference,
                status: booking.status,
                trip: booking.trip,
                providerId: booking.providerId,
              }))}
            />
          </div>
        </div>

        <div className="min-w-0 rounded-xl border p-4">
          <h2 className="font-semibold">{t("providerFleet")}</h2>
          {fleet.length === 0 ? (
            <p className="text-muted-foreground mt-3 text-sm">{t("noFleet")}</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {fleet.map((record) => (
                <li key={record.id} className="rounded-lg border p-3">
                  <p className="font-medium">{record.id}</p>
                  <p className="text-muted-foreground text-sm">
                    {record.kind === "VEHICLE" ? t("vehicle") : t("driver")} · v{record.version}
                  </p>
                  <a
                    className="text-primary mt-2 inline-block text-sm underline"
                    href={`/api/transport/fleet/${record.id}`}
                  >
                    {t("viewDetails")}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {provider ? (
        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border p-4">
            <h2 className="font-semibold">{t("fleet.title")}</h2>
            <FleetRegistrationForm />
          </div>
          <div className="rounded-xl border p-4">
            <h2 className="font-semibold">{t("assignment.title")}</h2>
            <AssignmentManagementForm
              bookings={bookings
                .filter((booking) =>
                  ["confirmed", "reserved"].includes(String(booking.status ?? "")),
                )
                .filter((booking) => booking.providerId === provider.id)
                .map((booking) => ({
                  id: booking.id,
                  reference: booking.reference,
                  status: booking.status,
                  version: booking.version,
                }))}
            />
          </div>
        </section>
      ) : null}

      <section className="rounded-xl border p-4">
        <h2 className="font-semibold">{t("driverWorkspace.title")}</h2>
        <p className="text-muted-foreground mt-1 text-sm">
          {provider ? t("driverWorkspace.blocker") : t("driverWorkspace.blocker")}
        </p>
        <div className="mt-3">
          <DriverWorkspace
            mode={provider ? "provider" : "driver"}
            driverRecords={fleet
              .filter((record) => record.kind === "DRIVER")
              .map((record) => ({ id: record.id, version: record.version }))}
          />
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border p-4">
          <h2 className="font-semibold">{t("bookingCreate.title")}</h2>
          <p className="text-muted-foreground mt-1 text-sm">{t("bookingCreate.subtitle")}</p>
          <div className="mt-4">
            <TransportBookingForm listings={listings} />
          </div>
        </div>
        <div className="rounded-xl border p-4">
          <h2 className="font-semibold">{t("complaints.title")}</h2>
          <p className="text-muted-foreground mt-1 text-sm">{t("complaints.subtitle")}</p>
          <ComplaintForm
            bookings={bookings.map((booking) => ({
              id: booking.id,
              reference: booking.reference,
            }))}
          />
          <div className="mt-6 border-t pt-4">
            <ComplaintWorkspace
              audience={isOperations ? "operations" : provider ? "provider" : "customer"}
            />
          </div>
        </div>
      </section>

      {(() => {
        const activeDelivery = bookings.find((booking) => booking.trip);
        if (!activeDelivery?.trip) return null;
        const trip = activeDelivery.trip;
        if (
          typeof trip !== "object" ||
          Array.isArray(trip) ||
          typeof trip.id !== "string" ||
          typeof trip.version !== "number"
        )
          return null;
        return (
          <section className="rounded-xl border p-4">
            <h2 className="font-semibold">{t("delivery.title")}</h2>
            <p className="text-muted-foreground mt-1 text-sm">{t("delivery.subtitle")}</p>
            <div className="mt-3">
              <DeliveryEvidenceWorkspace
                bookingId={activeDelivery.id}
                tripId={trip.id}
                tripVersion={trip.version}
                audience={provider ? "provider" : isOperations ? "operations" : "customer"}
              />
            </div>
          </section>
        );
      })()}

      {isOperations ? (
        <section className="rounded-xl border p-4">
          <h2 className="font-semibold">{t("operations.title")}</h2>
          <p className="text-muted-foreground mt-1 text-sm">{t("operations.subtitle")}</p>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground text-xs">{t("summary.bookings")}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{bookings.length}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground text-xs">{t("summary.trips")}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">
                {bookings.filter((booking) => booking.trip).length}
              </p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground text-xs">{t("summary.quotes")}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{quotes.length}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground text-xs">{t("summary.fleet")}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{fleet.length}</p>
            </div>
          </div>
        </section>
      ) : null}

      {bookings.some((booking) => booking.trip) ? (
        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border p-4">
            <h2 className="font-semibold">{t("delivery.title")}</h2>
            <ul className="mt-3 space-y-3">
              {bookings
                .filter((booking) => booking.trip)
                .map((booking) => (
                  <li key={booking.id} className="rounded-lg border p-3">
                    <p className="font-medium">{booking.reference}</p>
                    <p className="text-muted-foreground text-sm">
                      {t("delivery.status")}:
                      {booking.trip && typeof booking.trip === "object"
                        ? ` ${
                            typeof (booking.trip as { status?: unknown }).status === "string"
                              ? (booking.trip as { status: string }).status
                              : t("delivery.notStarted")
                          }`
                        : ` ${t("delivery.notStarted")}`}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-3 text-sm">
                      <a
                        className="text-primary underline"
                        href={`/api/transport/bookings/${booking.id}/tracking`}
                      >
                        {t("delivery.tracking")}
                      </a>
                      <a
                        className="text-primary underline"
                        href={`/api/transport/bookings/${booking.id}/delivery`}
                      >
                        {t("delivery.history")}
                      </a>
                    </div>
                  </li>
                ))}
            </ul>
          </div>
          {provider ? (
            <div className="rounded-xl border p-4">
              <h2 className="font-semibold">{t("trip.title")}</h2>
              <TripProgressForm
                bookings={bookings
                  .filter((booking) => booking.trip && booking.providerId === provider.id)
                  .map((booking) => ({
                    id: booking.id,
                    reference: booking.reference,
                    version: booking.version,
                    trip:
                      booking.trip && typeof booking.trip === "object"
                        ? {
                            id:
                              typeof (booking.trip as { id?: unknown }).id === "string"
                                ? (booking.trip as { id: string }).id
                                : "",
                            status:
                              typeof (booking.trip as { status?: unknown }).status === "string"
                                ? (booking.trip as { status: string }).status
                                : "",
                            version: Number((booking.trip as { version?: unknown }).version ?? 0),
                          }
                        : null,
                  }))}
              />
            </div>
          ) : null}
        </section>
      ) : null}

      {bookings.some((booking) => booking.price) ? (
        <section className="grid gap-4 md:grid-cols-2">
          {bookings
            .filter((booking) => booking.price)
            .map((booking) => {
              const price = booking.price as {
                quote?: { id?: string; version?: string };
                snapshot?: { amount?: string; currency?: "BDT" };
                transportFee?: { amount?: string; currency?: "BDT" };
                charges?: readonly {
                  code?: string;
                  amount?: { amount?: string; currency?: "BDT" };
                }[];
                total?: { amount?: string; currency?: "BDT" };
              };
              return (
                <FinanceSummary
                  key={booking.id}
                  acceptedQuote={Boolean(price.quote)}
                  goodsAmount={
                    price.snapshot?.amount
                      ? { amount: price.snapshot.amount, currency: "BDT" }
                      : null
                  }
                  transportFee={
                    price.transportFee?.amount
                      ? { amount: price.transportFee.amount, currency: "BDT" }
                      : null
                  }
                  charges={(price.charges ?? []).map((charge) =>
                    charge.amount?.amount
                      ? {
                          code: charge.code ?? null,
                          amount: { amount: charge.amount.amount, currency: "BDT" },
                        }
                      : { code: charge.code ?? null, amount: null },
                  )}
                  total={
                    price.total?.amount ? { amount: price.total.amount, currency: "BDT" } : null
                  }
                  paymentStatus={
                    persistedPayments.find((row) => row.bookingId === booking.id)?.status ??
                    "NOT_INITIATED"
                  }
                  codStatus={
                    persistedCod.find((row) => row.bookingId === booking.id)?.status ??
                    "NOT_COLLECTED"
                  }
                />
              );
            })}
        </section>
      ) : null}

      <section className="rounded-xl border p-4">
        <h2 className="font-semibold">{t("quotesTitle")}</h2>
        <p className="text-muted-foreground mt-1 text-sm">{t("quotesSubtitle")}</p>
        {quotes.length === 0 ? (
          <p className="text-muted-foreground mt-3 text-sm">{t("noQuotes")}</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {quotes.map((quote) => {
              const total =
                quote.acceptedSnapshot?.total.amount ?? quote.estimate?.total.amount ?? null;
              return (
                <li key={quote.id} className="flex flex-col gap-3 rounded-lg border p-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-medium">
                        {quote.goodsCategory} · {quote.vehicleCategory}
                      </p>
                      <p className="text-muted-foreground text-sm">
                        {t("booking")}: {bookingReferences.get(quote.bookingId) ?? quote.bookingId}
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="bg-muted inline-flex rounded-full px-2 py-0.5 text-xs font-medium">
                        {t(`status.${statusToken[quote.status as QuoteStatus]}`)}
                      </span>
                      {total ? (
                        <p className="mt-1 font-medium">
                          {t("total")}: {money(total)}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <p className="text-muted-foreground text-xs">
                    {t("expires")}:{" "}
                    {formatter.dateTime(new Date(quote.expiresAt), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}{" "}
                    · {t("version")}: {quote.version}
                  </p>
                  {quote.audience === "CUSTOMER" &&
                  ["ESTIMATED", "APPROVED"].includes(quote.status) ? (
                    <QuoteAcceptForm quoteId={quote.id} expectedVersion={quote.version} />
                  ) : null}
                  {quote.audience === "PROVIDER" &&
                  ["REQUESTED", "ESTIMATED"].includes(quote.status) ? (
                    <div className="flex flex-col gap-2">
                      <p className="text-sm font-medium">{t("provider.title")}</p>
                      <ProviderQuoteForm
                        quoteId={quote.id}
                        expectedVersion={quote.version}
                        goodsCategory={quote.goodsCategory}
                        vehicleCategory={quote.vehicleCategory}
                      />
                    </div>
                  ) : null}
                  {quote.audience === "OPERATIONS" && quote.status === "SUBMITTED" ? (
                    <div className="flex flex-col gap-2">
                      <p className="text-sm font-medium">{t("review.title")}</p>
                      <QuoteReviewForm quoteId={quote.id} expectedVersion={quote.version} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rounded-xl border p-4">
        <h2 className="font-semibold">{t("request.title")}</h2>
        <div className="mt-3">
          <QuoteRequestForm bookings={customerBookings} />
        </div>
      </section>
    </main>
  );
}

export default function TransportDashboardPage() {
  return (
    <Suspense fallback={<main className="p-8" aria-busy="true" />}>
      <TransportWorkspace />
    </Suspense>
  );
}
