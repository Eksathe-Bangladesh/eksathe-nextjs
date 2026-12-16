import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../../src/generated/prisma/client";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is required (isolated test database only).");
const parsed = new URL(url);
if (!/(^|_)test($|_)/i.test(parsed.pathname.slice(1)))
  throw new Error("Refusing to seed: TEST_DATABASE_URL must name a test database.");
if (parsed.port && parsed.port !== "5433")
  throw new Error("Refusing to seed: isolated cluster must be on port 5433.");

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
const password = "Member4-E2E-only-123!";
const passwordHash = await hashPassword(password);

const users = [
  { id: "e2e_customer", email: "e2e.customer@example.com", role: "customer" },
  { id: "e2e_provider", email: "e2e.provider@example.com", role: "provider" },
  { id: "e2e_driver", email: "e2e.driver@example.com", role: "driver" },
  { id: "e2e_ops", email: "e2e.ops@example.com", role: "staff" },
  { id: "e2e_finance", email: "e2e.finance@example.com", role: "staff" },
] as const;

for (const u of users) {
  await prisma.user.upsert({
    where: { email: u.email },
    update: { role: u.role, status: "active", emailVerified: true },
    create: {
      id: u.id,
      name: u.id,
      email: u.email,
      emailVerified: true,
      phone: "+8801700000000",
      role: u.role,
      status: "active",
    },
  });
  await prisma.account.upsert({
    where: { id: `m64-account-${u.id}` },
    update: { accountId: u.id, providerId: "credential", userId: u.id, password: passwordHash },
    create: {
      id: `m64-account-${u.id}`,
      accountId: u.id,
      providerId: "credential",
      userId: u.id,
      password: passwordHash,
    },
  });
}

await prisma.providerProfile.upsert({
  where: { userId: "e2e_provider" },
  update: { status: "APPROVED", district: "Dhaka" },
  create: {
    id: "e2e_provider_profile",
    userId: "e2e_provider",
    district: "Dhaka",
    status: "APPROVED",
    translations: {
      create: [
        { locale: "bn", name: "ই২ই পরিবহন", bio: "" },
        { locale: "en", name: "E2E Transport", bio: "" },
      ],
    },
  },
});

for (const [userId, permission] of [
  ["e2e_ops", "OPERATIONS"],
  ["e2e_finance", "FINANCE"],
] as const) {
  const existing = await prisma.staffGrant.findFirst({
    where: { userId, permission, scopeKey: "transport" },
  });
  if (!existing)
    await prisma.staffGrant.create({ data: { userId, permission, scopeKey: "transport" } });
}

await prisma.transportFleetRecord.upsert({
  where: { id: "e2e_vehicle_1" },
  update: {},
  create: {
    id: "e2e_vehicle_1",
    kind: "VEHICLE",
    providerId: "e2e_provider_profile",
    registrationNumber: "E2E-REG-1",
    version: 1,
    data: {},
  },
});
await prisma.transportFleetRecord.upsert({
  where: { id: "e2e_driver_record_1" },
  update: {},
  create: {
    id: "e2e_driver_record_1",
    kind: "DRIVER",
    providerId: "e2e_provider_profile",
    registrationNumber: "E2E-DRV-1",
    version: 1,
    data: {},
  },
});
const association = await prisma.transportDriverAssociation.findFirst({
  where: { userId: "e2e_driver", providerId: "e2e_provider_profile" },
});
if (!association)
  await prisma.transportDriverAssociation.create({
    data: {
      id: "e2e_association_1",
      providerId: "e2e_provider_profile",
      userId: "e2e_driver",
      driverRecordId: "e2e_driver_record_1",
      status: "ACTIVE",
      version: 1,
      activeAt: new Date("2026-12-01T00:00:00.000Z"),
    },
  });

await prisma.transportBookingRecord.upsert({
  where: { id: "e2e_booking_1" },
  update: {},
  create: {
    id: "e2e_booking_1",
    reference: "e2e-booking-ref-1",
    customerId: "e2e_customer",
    providerId: "e2e_provider_profile",
    listingId: "e2e_listing_1",
    version: 1,
    status: "confirmed",
    journey: {},
    price: {
      quote: { id: "e2e_quote_1", version: "1" },
      total: { amount: "110.00", currency: "BDT" },
    },
  },
});
await prisma.transportQuoteRecord.upsert({
  where: { id: "e2e_quote_1" },
  update: {},
  create: {
    id: "e2e_quote_1",
    bookingId: "e2e_booking_1",
    customerId: "e2e_customer",
    providerId: "e2e_provider_profile",
    goodsCategory: "general",
    vehicleCategory: "truck",
    distanceKm: "10",
    weightKg: "100",
    policyVersion: "pricing_v1",
    policyRevision: "pricing_r1",
    calculationRevision: "calculation_1",
    version: 1,
    status: "ACCEPTED",
    requestedAt: new Date("2026-12-01T00:00:00.000Z"),
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
    acceptedSnapshot: {
      snapshotVersion: "transport-quote-snapshot-v1",
      quoteId: "e2e_quote_1",
      policyVersion: "pricing_v1",
      policyRevision: "pricing_r1",
      calculationRevision: "calculation_1",
      currency: "BDT",
      lines: [
        { code: "BASE", kind: "BASE_FARE", amount: { amount: "100.00", currency: "BDT" } },
        { code: "FEE", kind: "ADDITIONAL_CHARGE", amount: { amount: "10.00", currency: "BDT" } },
      ],
      total: { amount: "110.00", currency: "BDT" },
      calculatedAt: "2026-12-01T00:00:00.000Z",
    },
  },
});
await prisma.transportTrip.upsert({
  where: { id: "e2e_trip_1" },
  update: {},
  create: {
    id: "e2e_trip_1",
    bookingId: "e2e_booking_1",
    reservationId: "e2e_reservation_1",
    vehicleId: "e2e_vehicle_1",
    driverId: "e2e_driver_record_1",
    status: "in-transit",
    version: 2,
  },
});

// Deterministic unread state for rerunnable E2E: clear prior customer
// notifications (including complaint-journey artefacts) and seed exactly one
// unread transport notification.
await prisma.notification.deleteMany({ where: { userId: "e2e_customer" } });
await prisma.notification.create({
  data: {
    userId: "e2e_customer",
    title: "Delivery completed",
    message: "Your transport delivery has been completed and confirmed.",
    href: "/dashboard/transport",
    translations: {
      create: [
        {
          locale: "en",
          title: "Delivery completed",
          message: "Your transport delivery has been completed and confirmed.",
        },
        {
          locale: "bn",
          title: "ডেলিভারি সম্পন্ন হয়েছে",
          message: "আপনার পরিবহন ডেলিভারি সম্পন্ন ও নিশ্চিত হয়েছে।",
        },
      ],
    },
  },
});

console.log("Member-4 E2E accounts ready (password: Member4-E2E-only-123!)");
await prisma.$disconnect();
