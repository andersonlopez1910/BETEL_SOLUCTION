import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { prisma } from "@betel/db";

const apiUrl = process.env.BETEL_TEST_API_URL;

test("tipos de ventas, secuencias y aislamiento entre organizaciones", { skip: !apiUrl }, async () => {
  const organizations: { id: string; userId: string }[] = [];
  async function request(path: string, token?: string, body?: unknown, method = "POST") {
    const response = await fetch(`${apiUrl}/v1${path}`, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as any };
  }
  async function session() {
    const marker = randomUUID().replace(/-/g, "");
    const nit = `88${Date.now()}${marker.slice(0, 4).replace(/[a-f]/g, "1")}`;
    const response = await request("/auth/dev/session", undefined, {
      email: `test-${marker}@example.invalid`,
      organizationNit: nit,
    });
    assert.equal(response.status, 200);
    organizations.push({ id: response.body.organization.id, userId: response.body.user.id });
    return response.body.accessToken as string;
  }
  try {
    const token = await session();
    const otherToken = await session();
    const customer = await request("/parties", token, {
      kind: "PERSON",
      identificationType: "CC",
      identificationNumber: "123456789",
      legalName: "Cliente de prueba",
      isCustomer: true,
    });
    assert.equal(customer.status, 201, JSON.stringify(customer.body));
    const createType = (code: string, owner = token) =>
      request("/accounting/voucher-types/new", owner, {
        code,
        name: "Factura comercial",
        category: "Ventas",
        active: true,
      });
    const abc = await createType("ABC");
    const sf = await createType("SF");
    const otherAbc = await createType("ABC", otherToken);
    assert.equal(abc.status, 201);
    assert.equal(sf.status, 201);
    assert.equal(otherAbc.status, 201);
    assert.ok(abc.body.data.integrations.includes("SALES_INVOICE"));
    const fiscalConfiguration = {
      providerName: "Proveedor de prueba",
      providerReference: "config-prueba",
      environment: "TEST",
      resolutionNumber: "987654",
      prefix: "TST",
      rangeFrom: "1",
      rangeTo: "1000",
      validFrom: "2026-01-01",
      validTo: "2026-12-31",
    };
    const configured = await request(`/accounting/voucher-types/${abc.body.data.id}`, token, {
      code: "ABC",
      name: "Factura comercial",
      category: "Ventas",
      active: true,
      integrations: ["SALES_INVOICE"],
      fiscalConfiguration,
    });
    assert.equal(configured.status, 200);
    const invalidRange = await request(`/accounting/voucher-types/${abc.body.data.id}`, token, {
      code: "ABC",
      name: "Factura comercial",
      category: "Ventas",
      active: true,
      integrations: ["SALES_INVOICE"],
      fiscalConfiguration: { ...fiscalConfiguration, rangeFrom: "1001" },
    });
    assert.equal(invalidRange.status, 422);
    const invalidDate = await request(`/accounting/voucher-types/${abc.body.data.id}`, token, {
      code: "ABC",
      name: "Factura comercial",
      category: "Ventas",
      active: true,
      integrations: ["SALES_INVOICE"],
      fiscalConfiguration: { ...fiscalConfiguration, validTo: "2025-12-31" },
    });
    assert.equal(invalidDate.status, 422);
    const list = await request("/invoice-catalog/voucher-types", token, undefined, "GET");
    assert.deepEqual(list.body.data.map((row: any) => [row.code, row.nextSequence]).sort(), [
      ["ABC", "1"],
      ["SF", "1"],
    ]);
    const otherList = await request("/invoice-catalog/voucher-types", otherToken, undefined, "GET");
    assert.equal(otherList.body.data.length, 1);
    assert.notEqual(otherList.body.data[0].id, abc.body.data.id);

    const draft = {
      customerId: customer.body.data.id,
      issueDate: "2026-11-29",
      paymentMethod: "CASH",
      paymentMethodCode: "10",
      currency: "COP",
      voucherTypeId: abc.body.data.id,
      lines: [{ description: "Servicio", quantity: 1, unitPrice: 1000, taxRate: 0 }],
    };
    const idempotentType = await createType("IDP");
    assert.equal(idempotentType.status, 201);
    const sameRequest = { ...draft, voucherTypeId: idempotentType.body.data.id, creationRequestId: randomUUID() };
    const retries = await Promise.all(Array.from({ length: 4 }, () => request("/invoices", token, sameRequest)));
    for (const item of retries) assert.equal(item.status, 201, JSON.stringify(item.body));
    assert.equal(new Set(retries.map(item => item.body.data.id)).size, 1);
    assert.ok(retries.every(item => item.body.data.voucherSnapshot.number === "1"));
    const conflictingRetry = await request("/invoices", token, { ...sameRequest, notes: "datos distintos" });
    assert.equal(conflictingRetry.status, 409);
    const independentInvoice = await request("/invoices", token, { ...sameRequest, creationRequestId: randomUUID() });
    assert.equal(independentInvoice.status, 201);
    assert.equal(independentInvoice.body.data.voucherSnapshot.number, "2");
    const attempts = await Promise.all(Array.from({ length: 5 }, () => request("/invoices", token, draft)));
    for (const item of attempts) assert.equal(item.status, 201, JSON.stringify(item.body));
    assert.deepEqual(
      attempts.map(item => Number(item.body.data.voucherSnapshot.number)).sort((a, b) => a - b),
      [1, 2, 3, 4, 5]
    );
    const firstDraft = attempts.find(item => item.body.data.voucherSnapshot.number === "1")!;
    const issued = await request(`/invoices/${firstDraft.body.data.id}/issue`, token);
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    assert.equal(issued.body.data.prefix, "ABC-");
    assert.equal(issued.body.data.number, "1");
    const sfInvoice = await request("/invoices", token, { ...draft, voucherTypeId: sf.body.data.id });
    assert.equal(sfInvoice.body.data.voucherSnapshot.number, "1");
    const issuedSf = await request(`/invoices/${sfInvoice.body.data.id}/issue`, token);
    assert.equal(issuedSf.status, 200, JSON.stringify(issuedSf.body));
    assert.equal(issuedSf.body.data.prefix, "SF-");
    assert.equal(issuedSf.body.data.number, "1");
    const crossTenant = await request("/invoices", token, { ...draft, voucherTypeId: otherAbc.body.data.id });
    assert.equal(crossTenant.status, 422);
    const after = await request("/invoice-catalog/voucher-types", token, undefined, "GET");
    assert.equal(after.body.data.find((row: any) => row.code === "ABC").nextSequence, "6");
    assert.equal(after.body.data.find((row: any) => row.code === "SF").nextSequence, "2");
    assert.equal(
      (await request(`/accounting/voucher-types/${abc.body.data.id}`, token, undefined, "DELETE")).status,
      409
    );
    const disabled = await request(`/accounting/voucher-types/${abc.body.data.id}`, token, {
      code: "ABC",
      name: "Factura comercial",
      category: "Ventas",
      active: false,
      integrations: ["SALES_INVOICE"],
    });
    assert.equal(disabled.status, 200);
    assert.deepEqual(disabled.body.data.fiscalConfiguration, fiscalConfiguration);
    const afterDisable = await request("/invoice-catalog/voucher-types", token, undefined, "GET");
    assert.ok(!afterDisable.body.data.some((row: any) => row.code === "ABC"));
    assert.equal((await request("/invoices", token, draft)).status, 422);
  } finally {
    for (const organization of organizations) {
      await prisma.journalEntry.deleteMany({ where: { organizationId: organization.id } });
      await prisma.invoice.deleteMany({ where: { organizationId: organization.id } });
      await prisma.organization.delete({ where: { id: organization.id } });
      await prisma.user.delete({ where: { id: organization.userId } });
    }
    await prisma.$disconnect();
  }
});
