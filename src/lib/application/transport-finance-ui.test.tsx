import { expect, test } from "bun:test";

import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { FinanceSummary } from "@/components/transport/finance-summary";
import {
  TransportFinanceWorkspace,
  type TransportFinanceWorkspaceData,
  type TransportBookingFinanceData,
} from "@/components/transport/transport-finance-workspace";

import bn from "../../../messages/bn.json";
import en from "../../../messages/en.json";

const money = (amount: string) => ({ amount, currency: "BDT" as const });
const workspace: TransportFinanceWorkspaceData = {
  ok: true,
  audience: "customer",
  bookings: [
    {
      id: "booking_1",
      reference: "booking-ref-1",
      providerId: "provider_1",
      customerId: "customer_1",
    },
  ],
  payments: [],
  collections: [],
  settlements: [],
  earnings: null,
  discrepancies: [],
  reconciliationHistory: [],
  settlementAvailable: false,
  payoutVerificationAvailable: false,
};
const booking: TransportBookingFinanceData = {
  ok: true,
  bookingId: "booking_1",
  quoteId: "quote_1",
  currency: "BDT",
  permissions: { pay: true, verify: true, collect: false, refund: false },
  financialAudit: [],
  acceptedSnapshot: {
    snapshotVersion: "transport-quote-snapshot-v1",
    quoteId: "quote_1",
    policyVersion: "pricing_v1",
    policyRevision: "pricing_r1",
    calculationRevision: "calculation_1",
    currency: "BDT",
    lines: [{ code: "FARE", kind: "BASE_FARE", amount: money("110.00") }],
    total: money("110.00"),
    calculatedAt: "2026-12-01T00:00:00.000Z",
  },
  payment: null,
  paymentHistory: [],
  methods: [{ code: "test_method", available: false }],
  codAvailable: false,
  cod: null,
  reconciliation: null,
  discrepancies: [],
};
for (const locale of ["en", "bn"] as const) {
  const messages = locale === "en" ? en : bn;
  const render = (ws = workspace, b = booking) =>
    renderToStaticMarkup(
      <NextIntlClientProvider timeZone="Asia/Dhaka" locale={locale} messages={messages}>
        <TransportFinanceWorkspace initialWorkspace={ws} initialBooking={b} />
      </NextIntlClientProvider>,
    );
  test(`financial customer controls localize BDT and disable unavailable methods in ${locale}`, () => {
    const html = render();
    expect(html).toContain(messages.transport.payments.title);
    expect(html).toContain(messages.transport.payments.acceptedAmount);
    expect(html).toContain("BDT");
    expect(html).not.toContain("₹");
    expect(html).toContain('value="test_method" disabled=""');
    expect(html).not.toContain('name="amount"');
  });
  test(`financial provider view cannot expose finance mutation controls in ${locale}`, () => {
    const html = render(
      { ...workspace, audience: "provider" },
      { ...booking, permissions: { pay: false, verify: false, collect: false, refund: false } },
    );
    expect(html).not.toContain(messages.transport.payments.prepareSettlement);
    expect(html).not.toContain(messages.transport.payments.report);
    expect(html).not.toContain(messages.transport.payments.initiate);
  });
  test(`financial operations view separates monitoring from settlement authority in ${locale}`, () => {
    const html = render(
      { ...workspace, audience: "operations" },
      { ...booking, permissions: { pay: false, verify: false, collect: false, refund: false } },
    );
    expect(html).toContain(messages.transport.payments.reconcile);
    expect(html).toContain(messages.transport.payments.audit);
    expect(html).not.toContain(messages.transport.payments.prepareSettlement);
  });
  test(`financial workspace renders loading, pending payment controls, and finance authority controls in ${locale}`, () => {
    const loadingHtml = renderToStaticMarkup(
      <NextIntlClientProvider timeZone="Asia/Dhaka" locale={locale} messages={messages}>
        <TransportFinanceWorkspace />
      </NextIntlClientProvider>,
    );
    expect(loadingHtml).toContain(messages.transport.payments.loading);
    expect(loadingHtml).toContain('aria-busy="true"');

    const pendingCustomerHtml = render(workspace, {
      ...booking,
      payment: {
        id: "pay_1",
        paymentReference: "pref_1",
        bookingId: "booking_1",
        acceptedQuoteId: "quote_1",
        amount: money("110.00"),
        currency: "BDT",
        methodCode: "test_method",
        version: 2,
        status: "PENDING",
        createdAt: "2026-12-01T00:00:00.000Z",
        initiatedAt: "2026-12-01T00:00:00.000Z",
        confirmedAt: null,
        transactionId: "txn_1",
        discrepancy: null,
      },
    });
    expect(pendingCustomerHtml).toContain(messages.transport.payments.verify);
    expect(pendingCustomerHtml).toContain(messages.transport.payments.cancel);

    const financeHtml = render(
      {
        ...workspace,
        audience: "finance",
        settlementAvailable: true,
        payoutVerificationAvailable: true,
        earnings: {
          collected: money("110.00"),
          completedRevenue: money("110.00"),
          commission: money("11.00"),
          payable: money("99.00"),
          settled: money("0.00"),
          pending: money("99.00"),
          refunds: money("0.00"),
          commissionReversed: money("0.00"),
          payableReversed: money("0.00"),
          includedCharges: money("0.00"),
        },
        settlements: [
          {
            id: "settle_1",
            providerId: "provider_1",
            reference: "batch_1",
            status: "PREPARED",
            version: 1,
            amount: "99.00",
            amountSettled: "0.00",
            periodStart: "2026-12-01T00:00:00.000Z",
            periodEnd: "2027-01-01T00:00:00.000Z",
            history: [],
          },
        ],
        discrepancies: [
          {
            id: "disc_1",
            bookingId: "booking_1",
            reconciliationId: "rec_1",
            status: "OPEN",
            version: 1,
            reason: "Mismatch",
            resolvedAt: null,
          },
        ],
      },
      {
        ...booking,
        permissions: { pay: false, verify: true, collect: false, refund: true },
        payment: {
          id: "pay_1",
          paymentReference: "pref_1",
          bookingId: "booking_1",
          acceptedQuoteId: "quote_1",
          amount: money("110.00"),
          currency: "BDT",
          methodCode: "test_method",
          version: 3,
          status: "CONFIRMED",
          createdAt: "2026-12-01T00:00:00.000Z",
          initiatedAt: "2026-12-01T00:00:00.000Z",
          confirmedAt: "2026-12-01T00:01:00.000Z",
          transactionId: "txn_1",
          discrepancy: null,
        },
      },
    );
    expect(financeHtml).toContain(messages.transport.payments.prepareSettlement);
    expect(financeHtml).toContain(messages.transport.payments.verifySettlement);
    expect(financeHtml).toContain(messages.transport.payments.verifyRefund);
    expect(financeHtml).toContain(messages.transport.payments.resolve);
  });
}
test("legacy transport finance summary uses BDT rather than the rupee symbol", () => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider timeZone="Asia/Dhaka" locale="en" messages={en}>
      <FinanceSummary
        paymentStatus="CONFIRMED"
        codStatus="NOT_COLLECTED"
        acceptedQuote
        goodsAmount={money("110.00")}
        transportFee={null}
        charges={[]}
        total={money("110.00")}
      />
    </NextIntlClientProvider>,
  );
  expect(html).toContain("BDT 110.00");
  expect(html).not.toContain("₹");
});
