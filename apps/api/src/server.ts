/**
 * API REST de Betel Solution (Fastify).
 *
 * Punto de entrada: `corepack pnpm dev` (desde la raíz) la ejecuta en http://localhost:4000.
 *
 * Convenciones de TODAS las rutas de negocio (respetarlas al agregar rutas nuevas):
 *   1. Seguridad: `preHandler: requireActor` (cualquier usuario) o `allowRoles(...)` (roles específicos).
 *   2. Validación: el body se valida con un esquema de @betel/contracts usando `safeParse`.
 *      Si falla → 422 con `details` para que el formulario muestre los errores.
 *   3. Multiempresa: los datos se leen/escriben con `withOrganizationScope(actor.organizationId, ...)`.
 *      El organizationId sale SIEMPRE del token (`request.actor`), nunca del body.
 *   4. Auditoría: toda creación o cambio relevante registra una fila en `AuditLog`
 *      dentro de la misma transacción.
 *   5. Respuesta: `{ data: ... }` (201 al crear).
 *
 * Mapa de rutas (prefijo /v1):
 *   Sesión ........... POST /auth/dev/session (solo desarrollo), GET /me
 *   Terceros ......... GET/POST /parties
 *   Productos ........ GET/POST /products
 *   Calendario ....... GET/POST /calendar-events
 *   Facturas ......... GET/POST /invoices, POST /invoices/:id/issue
 *   Doc. soporte ..... GET/POST /support-documents, POST /support-documents/:id/issue
 *   Contabilidad ..... GET /accounting/journal-entries
 *   Notificaciones ... GET /notifications, POST /notifications/:id/read
 *   Reportes ......... GET /reports/billing/* (ver src/reports.ts y src/collections.ts)
 *   Recaudos ......... POST /cash-receipts, POST /cash-receipts/:id/void, GET /collections/*,
 *                      POST /documents/email (ver src/collections.ts)
 *   Cobro en línea ... GET/POST /online-payments/*, GET/POST /public/payments/:token (ver src/payments.ts)
 *   Cotizaciones ..... GET/POST /quotes, /quotes/:id/(email|void|invoice) (ver src/quotes.ts)
 *   Remisiones ....... GET/POST /deliveries, /deliveries/:id/(email|void|invoice) (ver src/deliveries.ts)
 *   Recurrentes ...... GET/POST /recurring-invoices, /recurring-invoices/:id/(active|generate) (ver src/recurring.ts)
 *   Envío masivo ..... GET /reports/billing/mass-send (ver src/mass-send.ts)
 *   Tablero ......... GET /dashboard (ver src/dashboard.ts)
 *   Clientes ......... GET /reports/billing/portfolio, GET/POST /customers/:id/(statement|active) (ver src/portfolio.ts)
 *   Comercial ........ GET/POST /commercial-tasks, /commercial-tasks/:id/(complete|reopen) (ver src/commercial.ts)
 *   Compras y gastos . GET /reports/purchases/documents, GET/POST /purchases (ver src/purchases.ts)
 *   Eventos DIAN ... GET /reports/purchases/events, GET/POST /purchases/received-invoices (ver src/received-invoices.ts)
 *   Proveedores .... GET /reports/purchases/suppliers, /suppliers/:id/statement, POST /supplier-payments (ver src/payables.ts)
 *   Soportes ....... GET /reports/purchases/imports, POST /purchases/imports (+ legalize) (ver src/purchase-imports.ts)
 *   Productos ...... GET/POST/PUT/DELETE /products, GET /reports/products (ver src/products.ts)
 *   Inventario ..... GET /reports/inventory-documents, POST /inventory-documents (+ import, void) (ver src/inventory.ts)
 *   Costeo ......... GET /costing, POST /costing/:year/:month/calculate (ver src/costing.ts)
 *   Cajas y bancos . GET /reports/banks, GET /banks/:accountId/movements (ver src/banks.ts)
 *   Nómina ......... /payroll/settings, /payroll/employees, /payroll/runs, /payroll/electronic (ver src/payroll.ts)
 *   Contabilidad ... /accounting/chart, /accounting/accounts, /accounting/trial-balance, /accounting/journal (ver src/ledger.ts)
 *   Estados ........ GET /reports/income-statement, GET /reports/balance-sheet (ver src/statements.ts)
 *   Catálogo ....... GET /reports/catalog, GET /reports/catalog/:id (ver src/catalog/index.ts)
 *   Usuarios ....... GET/POST /organization/users, PUT /organization/users/:userId (ver src/users.ts)
 *
 * Cuando este archivo crezca, la idea es dividirlo en `src/routes/<modulo>.ts` (ver docs/TAREAS.md).
 */
import { createHash } from "node:crypto";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";
import Fastify from "fastify";
import { z } from "zod";
import { Prisma, prisma, withOrganizationScope } from "@betel/db";
import {
  calendarEventSchema,
  createInvoiceSchema,
  createSupportDocumentSchema,
  organizationProfileSchema,
  partySchema,
  saleTreatmentFromLegacy,
  thirdPartyEnrichmentSchema,
} from "@betel/contracts";
import { allowPermission, requireActor, type BetelJwt } from "./auth.js";
import { assertBalanced, calculateDocumentTotals, ensureDefaultAccounts } from "./accounting.js";
import { calculateInvoiceTaxes } from "./tax-engine.js";
import { calculateNitCheckDigit, getThirdPartyEnrichmentProvider } from "./third-party-enrichment.js";
import { generateInvoicePdf } from "./invoice-pdf.js";
import { normalizePartyIdentification } from "./party-identity.js";
import { getDianProvider } from "./dian.js";
import { registerCollectionRoutes } from "./collections.js";
import { registerPaymentRoutes } from "./payments.js";
import { registerPortfolioRoutes } from "./portfolio.js";
import { registerPurchaseRoutes } from "./purchases.js";
import { registerReceivedInvoiceRoutes } from "./received-invoices.js";
import { registerPayableRoutes } from "./payables.js";
import { registerPurchaseImportRoutes } from "./purchase-imports.js";
import { registerProductRoutes } from "./products.js";
import { registerInventoryRoutes } from "./inventory.js";
import { lockInventoryPolicy, readInventoryPolicy, registerInventoryPolicyRoutes } from "./inventory-policy.js";
import { registerCostingRoutes } from "./costing.js";
import { kardexShortages, registerKardexRoutes, syncKardex } from "./kardex.js";
import { registerBankRoutes } from "./banks.js";
import { registerPayrollRoutes } from "./payroll.js";
import { registerLedgerRoutes } from "./ledger.js";
import { registerStatementRoutes } from "./statements.js";
import { rankParties } from "./party-search.js";
import { registerCatalogRoutes } from "./catalog/index.js";
import { registerUserRoutes } from "./users.js";
import { permissionsOf } from "./permissions.js";
import { registerInvoicePrintRoutes } from "./invoice-print.js";
import { registerBillingTaxReportRoutes } from "./billing-tax-report.js";
import { nextPosNumber, registerPosRoutes } from "./pos.js";
import { registerTaxCatalogRoutes } from "./tax-catalog.js";
import { registerCommercialRoutes } from "./commercial.js";
import { registerDashboardRoutes } from "./dashboard.js";
import { registerDeliveryRoutes } from "./deliveries.js";
import { registerMassSendRoutes } from "./mass-send.js";
import { registerQuoteRoutes } from "./quotes.js";
import { registerRecurringRoutes, startRecurringScheduler } from "./recurring.js";
import { registerBillingReportRoutes, todayIn } from "./reports.js";

type DuplicateParty = {
  id: string;
  legalName: string;
  identificationType: string;
  identificationNumber: string;
  verificationDigit: string | null;
  isCustomer: boolean;
  isSupplier: boolean;
  isPayer: boolean;
  active: boolean;
};

const duplicatePartySelect = {
  id: true,
  legalName: true,
  identificationType: true,
  identificationNumber: true,
  verificationDigit: true,
  isCustomer: true,
  isSupplier: true,
  isPayer: true,
  active: true,
} satisfies Prisma.PartySelect;

async function findPartyByIdentification(
  organizationId: string,
  identificationType: string,
  identificationNumber: string
): Promise<DuplicateParty | null> {
  return withOrganizationScope(organizationId, tx =>
    tx.party.findFirst({
      where: { identificationType, identificationNumber },
      select: duplicatePartySelect,
    })
  );
}

function duplicatePartyResponse(party: DuplicateParty) {
  return {
    code: "THIRD_PARTY_ALREADY_EXISTS",
    error: "El tercero ya se encuentra registrado en el sistema.",
    message: "El tercero ya se encuentra registrado en el sistema.",
    thirdParty: party,
  };
}

// ─── Configuración ────────────────────────────────────────────────────────────

const isProduction = process.env.NODE_ENV === "production";
// En desarrollo hay un secreto por defecto; en producción JWT_SECRET es obligatorio (la API no arranca sin él).
const jwtSecret =
  process.env.JWT_SECRET ?? (isProduction ? undefined : "betel-local-development-secret-change-before-production");
if (!jwtSecret) throw new Error("JWT_SECRET es obligatorio en producción.");

const app = Fastify({ logger: true });
// CORS: solo el frontend (WEB_ORIGIN) puede llamar a la API desde el navegador.
await app.register(cors, { origin: process.env.WEB_ORIGIN ?? "http://localhost:3000" });
// Tokens de corta duración (15 min) para reducir el impacto si uno se filtra.
await app.register(jwt, { secret: jwtSecret, sign: { expiresIn: "15m" } });

/**
 * Errores lanzados con código HTTP (httpError dentro de las transacciones) y errores de Fastify (cuerpo muy grande,
 * JSON inválido…): responden { error: "<mensaje>" } como el resto de la API, que es lo que muestra la web. Sin esto,
 * Fastify pondría en `error` el nombre del código ("Conflict") y el mensaje en español quedaría oculto.
 * Los errores 5xx no exponen detalles internos.
 */
const fastifyMessages: Record<string, string> = {
  FST_ERR_CTP_BODY_TOO_LARGE: "El archivo o los datos enviados son demasiado grandes.",
  FST_ERR_CTP_INVALID_JSON_BODY: "Los datos enviados no son un JSON válido.",
  FST_ERR_CTP_EMPTY_JSON_BODY: "Los datos enviados están vacíos.",
};
app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, request, reply) => {
  const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
  if (status >= 500) {
    request.log.error(error);
    return reply.code(status).send({ error: "Error interno de la API. Intenta de nuevo." });
  }
  return reply.code(status).send({ error: fastifyMessages[error.code ?? ""] ?? error.message });
});

/**
 * La IP del usuario se guarda en AuditLog como hash (SHA-256 con el secreto como "sal"),
 * no en texto claro, por protección de datos personales. Permite comparar IPs sin exponerlas.
 */
const auditIp = (ip: string) => createHash("sha256").update(`${jwtSecret}:${ip}`).digest("hex");

// ─── Salud y sesión ───────────────────────────────────────────────────────────

/** Verificación de que la API está viva (la usan monitoreo y docs/human-test.md). Pública. */
app.get("/health", async () => ({ status: "ok", service: "betel-api", at: new Date().toISOString() }));

/**
 * POST /v1/auth/dev/session — SOLO DESARROLLO.
 * Crea (o reutiliza) un usuario OWNER y una organización de prueba y devuelve un token, sin contraseña.
 * Se registra únicamente si NODE_ENV ≠ production Y BETEL_ALLOW_INSECURE_DEV_AUTH=true.
 * Reemplazar por un login real (OIDC + MFA) antes de producción.
 *
 * Body opcional: { email?: string, organizationNit?: string }
 */
if (!isProduction && process.env.BETEL_ALLOW_INSECURE_DEV_AUTH === "true") {
  app.post("/v1/auth/dev/session", async (request, reply) => {
    const body = (request.body ?? {}) as { email?: string; organizationNit?: string };
    const email = body.email?.trim().toLowerCase() || "owner@betel.local";
    const nit = body.organizationNit?.replace(/\D/g, "") || "900999001";
    const user = await prisma.user.upsert({
      where: { email },
      update: { active: true },
      create: { email, displayName: "Propietario local", active: true },
    });
    const organization = await prisma.organization.upsert({
      where: { nit },
      update: {},
      create: { nit, verificationDigit: "1", legalName: "Organización de desarrollo Betel", dianEnabled: false },
    });
    // Un usuario nuevo entra como OWNER; uno existente conserva el rol y el estado asignados en
    // Configuración › Usuarios y permisos (así se prueba cada rol con «Probar como este usuario»).
    const membership = await prisma.membership.upsert({
      where: { organizationId_userId: { organizationId: organization.id, userId: user.id } },
      update: {},
      create: { organizationId: organization.id, userId: user.id, role: "OWNER" },
    });
    if (!membership.active) return reply.code(403).send({ error: "El usuario está desactivado en esta organización." });
    const payload: BetelJwt = {
      sub: user.id,
      email: user.email,
      organizationId: organization.id,
      role: membership.role,
    };
    return {
      accessToken: app.jwt.sign(payload),
      expiresIn: 900,
      organization: { id: organization.id, legalName: organization.legalName },
      user: { id: user.id, email: user.email },
    };
  });
}

/** GET /v1/me — Usuario actual, su rol y la organización activa. Útil para el encabezado del frontend. */
app.get("/v1/me", { preHandler: requireActor }, async request => {
  const actor = request.actor!;
  const organization = await prisma.organization.findUniqueOrThrow({
    where: { id: actor.organizationId },
    select: { id: true, legalName: true, nit: true, dianEnabled: true },
  });
  // Permisos efectivos (tabla editable de Usuarios y permisos): la web muestra u oculta acciones con ellos.
  return {
    user: { id: actor.sub, email: actor.email, role: actor.role },
    permissions: permissionsOf(actor.role, request.permissionOverrides),
    organization,
  };
});

/** Perfil maestro del emisor. El id de organización procede exclusivamente de la sesión autenticada. */
app.get("/v1/organization/profile", { preHandler: requireActor }, async request => {
  const organization = await withOrganizationScope(request.actor!.organizationId, tx =>
    tx.organization.findFirstOrThrow({ where: { id: request.actor!.organizationId } })
  );
  return { data: organization };
});

/** Actualiza información legal, tributaria y de contacto de la organización activa y deja trazabilidad. */
app.put("/v1/organization/profile", { preHandler: allowPermission("settings.manage") }, async (request, reply) => {
  const raw = request.body && typeof request.body === "object" ? (request.body as Record<string, unknown>) : {};
  // Los formularios HTML representan los opcionales vacíos como cadena: se normalizan antes de validar.
  const body = Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [key, typeof value === "string" && !value.trim() ? undefined : value])
  );
  const parsed = organizationProfileSchema.safeParse(body);
  if (!parsed.success)
    return reply.code(422).send({
      error: parsed.error.issues[0]?.message ?? "Datos del perfil inválidos.",
      details: parsed.error.flatten(),
    });

  const actor = request.actor!;
  if (parsed.data.personType === "PERSON" && (!parsed.data.firstName || !parsed.data.firstSurname))
    return reply
      .code(422)
      .send({ error: "Para una persona natural registra al menos el primer nombre y primer apellido." });
  try {
    const data = await withOrganizationScope(actor.organizationId, async tx => {
      const before = await tx.organization.findFirstOrThrow({ where: { id: actor.organizationId } });
      const value = parsed.data;
      const verificationDigit =
        value.identificationType === "NIT" ? String(calculateNitCheckDigit(value.nit)) : value.verificationDigit;
      const legalName =
        value.personType === "PERSON"
          ? [value.firstName, value.middleName, value.firstSurname, value.secondSurname].filter(Boolean).join(" ")
          : value.legalName;
      const updated = await tx.organization.update({
        where: { id: actor.organizationId },
        data: {
          ...value,
          legalName,
          verificationDigit,
          tradeName: value.tradeName || null,
          societyType: value.societyType || null,
          firstName: value.firstName || null,
          middleName: value.middleName || null,
          firstSurname: value.firstSurname || null,
          secondSurname: value.secondSurname || null,
          departmentCode: value.departmentCode || null,
          municipalityCode: value.municipalityCode || null,
          postalCode: value.postalCode || null,
          address: value.address || null,
          addressComplement: value.addressComplement || null,
          email: value.email || null,
          electronicInvoiceEmail: value.electronicInvoiceEmail || null,
          phoneCountryCode: value.phoneCountryCode || "+57",
          phone: value.phone || null,
          website: value.website || null,
          contactName: value.contactName || null,
          contactRole: value.contactRole || null,
          logoData: value.logoData || null,
          economicActivityCode: value.economicActivityCode || null,
          economicActivityName: value.economicActivityName || null,
          vatResponsibility: value.vatResponsibility || null,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.sub,
          entity: "Organization",
          entityId: actor.organizationId,
          action: "UPDATE_PROFILE",
          before: {
            nit: before.nit,
            verificationDigit: before.verificationDigit,
            legalName: before.legalName,
            address: before.address,
            municipalityCode: before.municipalityCode,
            vatResponsibility: before.vatResponsibility,
            hasLogo: Boolean(before.logoData),
            taxResponsibilities: before.taxResponsibilities,
            taxFlags: before.taxFlags,
            legalRepresentative: before.legalRepresentative,
          },
          after: {
            nit: updated.nit,
            verificationDigit: updated.verificationDigit,
            legalName: updated.legalName,
            address: updated.address,
            municipalityCode: updated.municipalityCode,
            vatResponsibility: updated.vatResponsibility,
            hasLogo: Boolean(updated.logoData),
            taxResponsibilities: updated.taxResponsibilities,
            taxFlags: updated.taxFlags,
            legalRepresentative: updated.legalRepresentative,
          },
          ipHash: auditIp(request.ip),
        },
      });
      return updated;
    });
    return { data };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      return reply.code(409).send({ error: "Ya existe una organización registrada con esa identificación." });
    throw error;
  }
});

// ─── Terceros (clientes / proveedores) ────────────────────────────────────────

/**
 * GET /v1/parties — Lista los terceros de la organización.
 * Query opcional:
 *   ?search= ... búsqueda por parecido en razón social, nombre comercial, identificación, correo y teléfono
 *                (sin tildes, tolera errores de tipeo; ver src/party-search.ts). Devuelve los 20 más parecidos.
 *   ?role=customer|supplier ... solo clientes (o proveedores) activos, para crear documentos.
 * Sin búsqueda: los primeros 50 por nombre. PENDIENTE: paginación.
 */
app.get<{ Querystring: { search?: string; role?: string } }>(
  "/v1/parties",
  { preHandler: requireActor },
  async request => {
    const actor = request.actor!;
    const search = request.query.search?.trim().slice(0, 120);
    const role = request.query.role;
    const roleFilter =
      role === "customer"
        ? { isCustomer: true, active: true }
        : role === "supplier"
          ? { isSupplier: true, active: true }
          : {};
    const data = await withOrganizationScope(actor.organizationId, async tx => {
      if (!search) return tx.party.findMany({ where: roleFilter, orderBy: { legalName: "asc" }, take: 50 });
      // El parecido se calcula en memoria sobre los terceros de la empresa (hasta 5.000).
      const candidates = await tx.party.findMany({ where: roleFilter, orderBy: { legalName: "asc" }, take: 5000 });
      return rankParties(candidates, search, 20);
    });
    return { data };
  }
);

/** Consulta ligera para advertir duplicados mientras se diligencia el formulario. */
app.get<{ Querystring: { identificationType?: string; identificationNumber?: string } }>(
  "/v1/parties/duplicate-check",
  { preHandler: requireActor },
  async (request, reply) => {
    const identificationType = request.query.identificationType?.trim().toUpperCase() ?? "";
    const normalized = normalizePartyIdentification(
      identificationType,
      request.query.identificationNumber ?? ""
    ).identificationNumber;
    if (!identificationType || normalized.length < 3)
      return reply.code(422).send({ error: "Indica un tipo y número de identificación válidos." });
    const party = await findPartyByIdentification(request.actor!.organizationId, identificationType, normalized);
    return { data: { exists: Boolean(party), ...(party && { party }) } };
  }
);

/**
 * POST /v1/parties — Crea un tercero. Body: partySchema (@betel/contracts).
 * Roles: OWNER, ADMIN, ACCOUNTANT, SALES. Registra AuditLog "CREATE".
 */
/** Consulta explícita al registro público RUES/Datos Abiertos; los resultados nunca se guardan automáticamente. */
app.post(
  "/v1/third-parties/enrich",
  { preHandler: allowPermission("parties.edit") },
  async (request, reply) => {
    const parsed = thirdPartyEnrichmentSchema.safeParse(request.body);
    if (!parsed.success)
      return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? "Consulta inválida." });
    try {
      const result = await getThirdPartyEnrichmentProvider().lookup(parsed.data.identificationNumber);
      const verificationDigit =
        parsed.data.identificationType === "NIT"
          ? String(calculateNitCheckDigit(parsed.data.identificationNumber))
          : undefined;
      await withOrganizationScope(request.actor!.organizationId, tx =>
        tx.auditLog.create({
          data: {
            organizationId: request.actor!.organizationId,
            userId: request.actor!.sub,
            entity: "PartyEnrichment",
            entityId: "lookup",
            action: "RUES_LOOKUP",
            after: { source: result.source, found: result.found },
            ipHash: auditIp(request.ip),
          },
        })
      );
      return { data: { ...result, verificationDigit } };
    } catch (error) {
      return reply.code(503).send({
        error:
          error instanceof Error
            ? `No se pudo consultar el registro público: ${error.message}`
            : "No se pudo consultar el registro público.",
      });
    }
  }
);

app.post("/v1/parties", { preHandler: allowPermission("parties.edit") }, async (request, reply) => {
  const body = request.body as {
    identificationType?: string;
    identificationNumber?: string;
    verificationDigit?: string;
  };
  const normalized = normalizePartyIdentification(
    body.identificationType ?? "",
    body.identificationNumber ?? "",
    body.verificationDigit
  );
  const parsed = partySchema.safeParse({
    ...(request.body as object),
    identificationType: body.identificationType?.trim().toUpperCase(),
    identificationNumber: normalized.identificationNumber,
    verificationDigit: normalized.verificationDigit,
  });
  if (!parsed.success)
    return reply.code(422).send({ error: "Datos del tercero inválidos", details: parsed.error.flatten() });
  const actor = request.actor!;
  const duplicate = await findPartyByIdentification(
    actor.organizationId,
    parsed.data.identificationType,
    parsed.data.identificationNumber
  );
  if (duplicate) return reply.code(409).send(duplicatePartyResponse(duplicate));
  let party;
  try {
    party = await withOrganizationScope(actor.organizationId, async tx => {
      const created = await tx.party.create({ data: { ...parsed.data, organizationId: actor.organizationId } });
      await tx.auditLog.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.sub,
          entity: "Party",
          entityId: created.id,
          action: "CREATE",
          after: parsed.data,
          ipHash: auditIp(request.ip),
        },
      });
      return created;
    });
  } catch (error) {
    // La restricción UNIQUE es la barrera final ante dos guardados simultáneos.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await findPartyByIdentification(
        actor.organizationId,
        parsed.data.identificationType,
        parsed.data.identificationNumber
      );
      if (existing) return reply.code(409).send(duplicatePartyResponse(existing));
    }
    throw error;
  }
  return reply.code(201).send({ data: party });
});

// ─── Productos y servicios: ver src/products.ts (registerProductRoutes) ────────

// ─── Calendario ───────────────────────────────────────────────────────────────

/** GET /v1/calendar-events — Eventos de la organización ordenados por fecha de inicio. */
app.get("/v1/calendar-events", { preHandler: requireActor }, async request => {
  const actor = request.actor!;
  return {
    data: await withOrganizationScope(actor.organizationId, tx =>
      tx.calendarEvent.findMany({ orderBy: { startsAt: "asc" }, take: 100 })
    ),
  };
});

/** POST /v1/calendar-events — Crea un evento; el creador queda como dueño (ownerId). Body: calendarEventSchema. */
app.post("/v1/calendar-events", { preHandler: allowPermission("calendar.manage") }, async (request, reply) => {
  const parsed = calendarEventSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(422).send({ error: "Evento inválido", details: parsed.error.flatten() });
  const actor = request.actor!;
  const event = await withOrganizationScope(actor.organizationId, async tx => {
    const created = await tx.calendarEvent.create({
      data: { ...parsed.data, organizationId: actor.organizationId, ownerId: actor.sub },
    });
    await tx.auditLog.create({
      data: {
        organizationId: actor.organizationId,
        userId: actor.sub,
        entity: "CalendarEvent",
        entityId: created.id,
        action: "CREATE",
        after: { title: created.title, startsAt: created.startsAt },
        ipHash: auditIp(request.ip),
      },
    });
    return created;
  });
  return reply.code(201).send({ data: event });
});

// ─── Facturas de venta ────────────────────────────────────────────────────────
//
// Ciclo de vida: DRAFT (borrador, editable) → ISSUED (emitida, contabilizada, inmutable).
// El estado interno (`status`) es independiente del estado DIAN (`dianStatus`).

/**
 * POST /v1/invoices — Crea una factura en BORRADOR. Body: createInvoiceSchema.
 * Los totales se calculan en el servidor (no se confía en los que envíe el navegador).
 * No genera asiento contable ni se envía a la DIAN; eso ocurre en /issue.
 */
/** Catálogo listo para facturar. El POST de la factura vuelve a resolver el maestro en el servidor. */
app.get<{ Querystring: { search?: string } }>(
  "/v1/invoice-catalog/products",
  { preHandler: requireActor },
  async request => {
    const search = request.query.search?.trim().slice(0, 120);
    const data = await withOrganizationScope(request.actor!.organizationId, tx =>
      tx.product.findMany({
        where: {
          active: true,
          ...(search && {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { sku: { contains: search, mode: "insensitive" } },
              { gtin: { contains: search, mode: "insensitive" } },
              { description: { contains: search, mode: "insensitive" } },
            ],
          }),
        },
        include: { taxConfig: true, inventoryConfig: true },
        orderBy: { name: "asc" },
        take: 50,
      })
    );
    return { data };
  }
);

const invoiceVoucherSchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  category: z.string(),
  active: z.boolean(),
  integrations: z.array(z.string()).default([]),
});
const invoiceVoucherListSchema = z.array(invoiceVoucherSchema);
const invoiceVoucherSequencesSchema = z.record(z.string(), z.string().regex(/^\d+$/));

app.get("/v1/invoice-catalog/voucher-types", { preHandler: allowPermission("invoices.create") }, async request => {
  const rows = await withOrganizationScope(request.actor!.organizationId, tx =>
    tx.$queryRaw<{ voucherTypes: unknown; voucherSequences: unknown }[]>`SELECT "voucherTypes", "voucherSequences" FROM "Organization" WHERE id = ${request.actor!.organizationId}`
  );
  const sequences = invoiceVoucherSequencesSchema.parse(rows[0]?.voucherSequences ?? {});
  return { data: invoiceVoucherListSchema.parse(rows[0]?.voucherTypes ?? [])
    .filter(item => item.category === "Ventas" && item.active)
    .map(({ id, code, name, integrations }) => ({ id, code, name, nextSequence: (BigInt(sequences[id] ?? "0") + 1n).toString(), documentType: integrations.includes("POS") && !integrations.includes("SALES_INVOICE") && !integrations.includes("ELECTRONIC_INVOICE") ? "POS" : "FE" })) };
});

app.post(
  "/v1/invoices",
  { preHandler: allowPermission("invoices.create") },
  async (request, reply) => {
    const parsed = createInvoiceSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(422).send({ error: "Factura inválida", details: parsed.error.flatten() });
    const actor = request.actor!;
    const invoice = await withOrganizationScope(actor.organizationId, async tx => {
      const requestId = parsed.data.creationRequestId;
      const requestHash = requestId ? createHash("sha256").update(JSON.stringify(parsed.data)).digest("hex") : undefined;
      if (requestId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice-request:${actor.organizationId}:${requestId}`}))`;
        const previous = await tx.$queryRaw<{ id: string; creationRequestHash: string | null }[]>`
          SELECT id, "creationRequestHash" FROM "Invoice"
          WHERE "organizationId" = ${actor.organizationId} AND "creationRequestId" = ${requestId}
        `;
        if (previous.length) {
          if (previous[0]!.creationRequestHash !== requestHash)
            throw Object.assign(new Error("La solicitud ya fue utilizada con otros datos. Inicia una nueva factura."), { statusCode: 409 });
          return tx.invoice.findFirstOrThrow({ where: { id: previous[0]!.id, organizationId: actor.organizationId }, include: { lines: true } });
        }
      }
      let voucherSnapshot: { id: string; code: string; name: string; number: string } | undefined;
      let documentType = parsed.data.documentType;
      if (parsed.data.voucherTypeId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`voucher-types:${actor.organizationId}`}))`;
        const [organization] = await tx.$queryRaw<{ voucherTypes: unknown; voucherSequences: unknown }[]>`
          SELECT "voucherTypes", "voucherSequences" FROM "Organization" WHERE id = ${actor.organizationId}
        `;
        const types = invoiceVoucherListSchema.parse(organization?.voucherTypes ?? []);
        const voucher = types.find(item => item.id === parsed.data.voucherTypeId);
        if (!voucher || !voucher.active || voucher.category !== "Ventas")
          throw Object.assign(new Error("Selecciona un tipo de comprobante de ventas activo."), { statusCode: 422 });
        documentType = voucher.integrations.includes("POS") && !voucher.integrations.includes("SALES_INVOICE") && !voucher.integrations.includes("ELECTRONIC_INVOICE") ? "POS" : "FE";
        const sequences = invoiceVoucherSequencesSchema.parse(organization?.voucherSequences ?? {});
        const number = (BigInt(sequences[voucher.id] ?? "0") + 1n).toString();
        voucherSnapshot = { id: voucher.id, code: voucher.code, name: voucher.name, number };
        sequences[voucher.id] = number;
        await tx.$executeRaw`UPDATE "Organization" SET "voucherSequences" = ${JSON.stringify(sequences)}::jsonb WHERE id = ${actor.organizationId}`;
      }
      // El cliente debe existir en ESTA organización (RLS) y estar marcado como cliente.
      const customer = await tx.party.findFirst({
        where: { id: parsed.data.customerId, isCustomer: true },
        select: { id: true },
      });
      if (!customer) {
        // Fastify usa `statusCode` del error para responder 404; el throw también revierte la transacción.
        const error = new Error("Cliente no encontrado en esta organización.") as Error & { statusCode: number };
        error.statusCode = 404;
        throw error;
      }
      const productIds = parsed.data.lines.map(line => line.productId).filter((id): id is string => !!id);
      const products = productIds.length
        ? await tx.product.findMany({ where: { id: { in: productIds }, active: true }, include: { taxConfig: true } })
        : [];
      const productById = new Map(products.map(product => [product.id, product]));
      // Canal de facturación configurado en el producto: FE, POS, AMBOS o NO_FACTURABLE.
      for (const product of products) {
        if (product.billingChannel === "NO_FACTURABLE")
          throw Object.assign(new Error(`${product.name} está configurado como no facturable.`), { statusCode: 422 });
        if (documentType === "POS" && product.billingChannel === "FE")
          throw Object.assign(new Error(`${product.name} solo se factura con factura electrónica.`), { statusCode: 422 });
        if (documentType === "FE" && product.billingChannel === "POS")
          throw Object.assign(new Error(`${product.name} solo se factura con documento equivalente POS.`), { statusCode: 422 });
      }
      if (productIds.some(id => !productById.has(id))) {
        const error = new Error("Uno o más productos no están activos o no pertenecen a esta empresa.") as Error & {
          statusCode: number;
        };
        error.statusCode = 422;
        throw error;
      }
      // El maestro aporta unidad, impuesto e INC; precio y descripción se congelan como snapshot de la factura.
      const materialized = parsed.data.lines.map(line => {
        const product = line.productId ? productById.get(line.productId) : undefined;
        const taxTreatment =
          line.taxTreatment ??
          ((product?.taxConfig?.taxTreatment ?? product?.taxTreatment ?? "TAXED") as
            "TAXED" | "EXEMPT" | "EXCLUDED" | "OTHER");
        return {
          ...line,
          product,
          taxTreatment,
          taxRate:
            taxTreatment === "TAXED" ? Number(product?.taxConfig?.vatRate ?? product?.taxRate ?? line.taxRate) : 0,
          incRate: line.incRate ?? Number(product?.taxConfig?.appliesInc ? (product.taxConfig.incRate ?? 0) : 0),
          // Parametrización del producto (motor único): si su precio incluye impuestos, se discriminan.
          includesTax: line.priceIncludesTax ?? product?.priceIncludesTaxes ?? false,
        };
      });
      const aiu = parsed.data.aiu;
      const totals = calculateInvoiceTaxes(materialized, aiu);
      const lines = materialized.map((line, index) => {
        const calculated = totals.lines[index]!;
        return {
          productId: line.productId,
          internalCode: line.product?.sku,
          unitCode: line.product?.unit,
          unitName: line.product?.unit,
          description: line.description || line.product?.description || line.product?.name || "Ítem",
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discountRate: line.discountRate ?? 0,
          discountType: line.discountType,
          discountValue: line.discountValue,
          discountReason: line.discountReason,
          grossAmount: calculated.grossAmount,
          discountAmount: calculated.discountAmount,
          taxableBase: calculated.taxableBase,
          taxTreatment: line.taxTreatment,
          taxRate: calculated.taxRate,
          taxAmount: calculated.taxAmount,
          incRate: calculated.incRate,
          incAmount: calculated.incAmount,
          withholdingTotal: calculated.withholdingTotal,
          lineTotal: calculated.lineTotal,
          // Fotografía tributaria: si después cambia el producto, la factura conserva estos valores.
          priceIncludesTax: line.includesTax,
          saleTaxTreatment:
            line.product?.saleTaxTreatment ??
            saleTreatmentFromLegacy(line.taxTreatment, Number(line.taxRate), Number(line.incRate) > 0),
          unitAccountingCost: line.product ? line.product.accountingCost : null,
          taxes: {
            create: [
              ...(calculated.taxRate.isPositive()
                ? [
                    {
                      taxType: "VAT",
                      taxCode: "01",
                      // Con AIU, la base del IVA puede ser la base AIU o la utilidad (ver tax-engine.ts).
                      taxableBase: calculated.vatBase,
                      rate: calculated.taxRate,
                      amount: calculated.taxAmount,
                    },
                  ]
                : []),
              ...(calculated.incRate.isPositive()
                ? [
                    {
                      taxType: "INC",
                      taxCode: "04",
                      taxableBase: calculated.taxableBase,
                      rate: calculated.incRate,
                      amount: calculated.incAmount,
                    },
                  ]
                : []),
            ],
          },
          withholdings: {
            create: calculated.withholdings.map(item => ({
              withholdingType: item.withholdingType,
              conceptCode: item.conceptCode,
              taxableBase: item.taxableBase,
              rate: item.rate,
              amount: item.amount,
            })),
          },
        };
      });
      const created = await tx.invoice.create({
        data: {
          organizationId: actor.organizationId,
          customerId: customer.id,
          documentType,
          orderReference: parsed.data.orderReference,
          issueDate: parsed.data.issueDate,
          dueDate: parsed.data.dueDate,
          paymentTerm: parsed.data.paymentMethod,
          paymentMethodCode: parsed.data.paymentMethodCode,
          currency: parsed.data.currency,
          exchangeRate: parsed.data.exchangeRate,
          notes: parsed.data.notes,
          internalNotes: parsed.data.internalNotes,
          subtotal: totals.subtotal,
          discountTotal: totals.discountTotal,
          taxableBase: totals.taxableBase,
          taxTotal: totals.taxTotal,
          incTotal: totals.incTotal,
          withholdingTotal: totals.withholdingTotal,
          total: totals.total,
          estimatedNetReceivable: totals.estimatedNetReceivable,
          ...(aiu &&
            totals.aiu && {
              aiuModel: aiu.model,
              aiuAdministrationRate: aiu.administrationRate,
              aiuContingencyRate: aiu.contingencyRate,
              aiuProfitRate: aiu.profitRate,
              aiuAdministration: totals.aiu.administration,
              aiuContingency: totals.aiu.contingency,
              aiuProfit: totals.aiu.profit,
              aiuVatBase: aiu.vatBase,
              aiuWithholdingBase: aiu.withholdingBase,
              aiuIcaBase: aiu.icaBase,
            }),
          lines: { create: lines },
        },
        include: { lines: true },
      });
      if (voucherSnapshot) {
        await tx.$executeRaw`UPDATE "Invoice" SET "voucherSnapshot" = ${JSON.stringify(voucherSnapshot)}::jsonb WHERE id = ${created.id} AND "organizationId" = ${actor.organizationId}`;
      }
      if (requestId) {
        await tx.$executeRaw`UPDATE "Invoice" SET "creationRequestId" = ${requestId}, "creationRequestHash" = ${requestHash!} WHERE id = ${created.id} AND "organizationId" = ${actor.organizationId}`;
      }
      await tx.auditLog.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.sub,
          entity: "Invoice",
          entityId: created.id,
          action: "CREATE_DRAFT",
          after: { total: created.total.toString(), lines: created.lines.length, ...(voucherSnapshot ? { voucher: voucherSnapshot } : {}) },
          ipHash: auditIp(request.ip),
        },
      });
      return { ...created, voucherSnapshot };
    });
    return reply.code(201).send({
      data: invoice,
      message: "Borrador creado. La transmisión DIAN se ejecutará mediante un adaptador habilitado.",
    });
  }
);

/**
 * POST /v1/invoices/:id/issue — Emite una factura en borrador. Roles: OWNER, ADMIN, ACCOUNTANT.
 *
 * En una sola transacción:
 *   1. Genera el asiento contable (JournalEntry) de partida doble:
 *        Débito  130505 Clientes ............ total
 *        Crédito 413595 Ingresos ............ total − IVA
 *        Crédito 240805 IVA generado ........ IVA (si aplica)
 *   2. Cambia la factura a ISSUED con el estado DIAN devuelto por el proveedor.
 *   3. Guarda el ElectronicEvent (respuesta del proveedor), una Notification y el AuditLog.
 *
 * OBSERVACIÓN: el proveedor DIAN se llama ANTES de verificar que la factura exista. Con el
 * adaptador sandbox no importa, pero con un proveedor real habría que validar primero y usar
 * una cola con idempotencia (ver docs/TAREAS.md).
 */
app.post<{ Params: { id: string } }>(
  "/v1/invoices/:id/issue",
  { preHandler: allowPermission("invoices.issue") },
  async (request, reply) => {
    const actor = request.actor!;
    const target = await withOrganizationScope(actor.organizationId, tx =>
      tx.invoice.findFirst({ where: { id: request.params.id }, select: { documentType: true } })
    );
    const isPos = target?.documentType === "POS";
    // Factura electrónica o documento equivalente POS: mismo motor tributario, distinto documento y numeración.
    const providerResult = await (isPos ? getDianProvider().submitPosDocument : getDianProvider().submitSalesInvoice).call(
      getDianProvider(),
      { invoiceId: request.params.id, organizationId: actor.organizationId }
    );
    let prefix = isPos ? "POS-" : "FE-";
    const result = await withOrganizationScope(actor.organizationId, async tx => {
      await lockInventoryPolicy(tx, actor.organizationId);
      const invoice = await tx.invoice.findFirst({
        where: { id: request.params.id, status: "DRAFT" },
        include: {
          organization: {
            select: { legalName: true, nit: true, verificationDigit: true, address: true, email: true, logoData: true },
          },
          lines: true,
          customer: {
            select: {
              legalName: true,
              identificationType: true,
              identificationNumber: true,
              address: true,
              email: true,
            },
          },
        },
      });
      if (!invoice) return null; // No existe o ya fue emitida → 404 más abajo.
      const managed = await tx.product.findMany({
        where: { organizationId: actor.organizationId, inheritInventoryPolicy: true, id: { in: invoice.lines.flatMap(line => line.productId ?? []) } },
        select: { id: true, inventoryConfig: { select: { controlled: true } } },
      });
      const byId = new Map(managed.map(product => [product.id, Boolean(product.inventoryConfig?.controlled)]));
      const policy = [...byId.values()].some(Boolean) ? await readInventoryPolicy(tx, actor.organizationId) : undefined;
      if ([...byId.values()].some(Boolean) && (!policy || policy.fechaEfectiva > invoice.issueDate.toISOString().slice(0, 10)))
        throw Object.assign(new Error("La fecha de la factura requiere una política general de inventarios vigente."), { statusCode: 422 });
      for (const line of invoice.lines) {
        if (!line.productId || !byId.has(line.productId)) continue;
        const controlled = byId.get(line.productId);
        await tx.invoiceLine.update({ where: { id: line.id }, data: {
          costTotal: null,
          unitAccountingCost: null,
          inventoryPosting: controlled && policy ? {
            system: policy.sistema,
            method: policy.metodo,
            effectiveDate: policy.fechaEfectiva,
            ...(policy.sistema === "PERMANENTE" && { inventoryAccountId: policy.cuentas.inventario, costOfSalesAccountId: policy.cuentas.costoVentas }),
          } : { controlled: false },
        } });
      }
      const accounts = await ensureDefaultAccounts(tx, actor.organizationId);
      // Mismos valores del motor tributario: ingreso = total − IVA − INC; cada impuesto a su cuenta.
      const revenue = invoice.total.minus(invoice.taxTotal).minus(invoice.incTotal).toNumber();
      const journalLines = [
        { accountId: accounts["130505"].id, debit: Number(invoice.total), credit: 0, memo: "Cuenta por cobrar" },
        { accountId: accounts["413595"].id, debit: 0, credit: revenue, memo: "Ingreso por venta" },
        ...(Number(invoice.taxTotal) > 0
          ? [{ accountId: accounts["240805"].id, debit: 0, credit: Number(invoice.taxTotal), memo: "IVA generado" }]
          : []),
        ...(Number(invoice.incTotal) > 0
          ? [{ accountId: accounts["246405"].id, debit: 0, credit: Number(invoice.incTotal), memo: "INC generado" }]
          : []),
      ];
      assertBalanced(journalLines); // Si no cuadra, lanza error y se revierte todo.
      await tx.journalEntry.create({
        data: {
          organizationId: actor.organizationId,
          reference: `${isPos ? "POS" : "FV"}-${invoice.id}`,
          date: invoice.issueDate,
          description: `${isPos ? "Documento equivalente POS" : "Factura de venta"} a ${invoice.customer.legalName}`,
          status: "POSTED",
          postedAt: new Date(),
          sourceType: "Invoice",
          sourceId: invoice.id,
          lines: { create: journalLines },
        },
      });
      let nextNumber: string;
      if (isPos) {
        // Documento equivalente POS: consecutivo dentro del rango de la resolución DIAN vigente.
        const settings = await tx.organization.findFirstOrThrow({
          where: { id: actor.organizationId },
          select: {
            posPrefix: true,
            posResolutionNumber: true,
            posResolutionDate: true,
            posRangeFrom: true,
            posRangeTo: true,
            posValidityMonths: true,
          },
        });
        prefix = `${settings.posPrefix}-`;
        const used = await tx.invoice.findMany({
          where: { documentType: "POS", prefix, number: { not: null } },
          select: { number: true },
        });
        const next = nextPosNumber(settings, used.map(item => Number(item.number)).filter(Number.isFinite), todayIn("America/Bogota"));
        if ("error" in next) throw Object.assign(new Error(next.error), { statusCode: 422 });
        nextNumber = String(next.number);
      } else {
        const snapshot = z.object({
          code: z.string().regex(/^[A-Z0-9]{1,12}$/),
          number: z.string().regex(/^[1-9]\d*$/),
        }).safeParse(invoice.voucherSnapshot);
        if (snapshot.success) {
          prefix = `${snapshot.data.code}-`;
          nextNumber = snapshot.data.number;
        } else {
          nextNumber = String(
            (await tx.invoice.count({ where: { organizationId: actor.organizationId, prefix } })) + 1
          ).padStart(8, "0");
        }
      }
      const issued = await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          status: "ISSUED",
          dianStatus: providerResult.status,
          prefix,
          number: nextNumber,
          pdfRepresentation: generateInvoicePdf(invoice.organization, invoice.customer, {
            ...invoice,
            prefix,
            number: nextNumber,
            dianStatus: providerResult.status,
          }),
          pdfGeneratedAt: new Date(),
          pdfVersion: 6,
        },
      });
      // Costeo automático: la venta sale al costo del kárdex y contabiliza su costo de ventas (CMV-<documento>-1).
      const kardex = await syncKardex(tx, actor.organizationId, invoice.lines.map(line => line.productId));
      const shortages = kardex ? kardexShortages(kardex, invoice.id) : [];
      if (shortages.length)
        throw Object.assign(
          new Error(
            `Sin existencias suficientes: ${shortages.map(item => `${item.name} (faltan ${item.missing})`).join(", ")}. Registra la compra o un ajuste de inventario, o permite inventario negativo en el producto.`
          ),
          { statusCode: 422 }
        );
      await tx.electronicEvent.create({
        data: {
          organizationId: actor.organizationId,
          invoiceId: invoice.id,
          kind: isPos ? "POS_EQUIVALENT" : "SALES_INVOICE",
          status: providerResult.status,
          providerResponse: providerResult.providerResponse as Prisma.InputJsonValue,
        },
      });
      await tx.notification.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.sub,
          kind: "DIAN",
          title: "Factura en cola DIAN",
          body: `La factura ${issued.id} quedó en cola del entorno ${providerResult.providerResponse.mode ?? "configurado"}.`,
          actionUrl: `/facturacion/${issued.id}`,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.sub,
          entity: "Invoice",
          entityId: invoice.id,
          action: "ISSUE",
          after: { dianStatus: providerResult.status, journalReference: `${isPos ? "POS" : "FV"}-${invoice.id}` },
          ipHash: auditIp(request.ip),
        },
      });
      return { issued, inventoryWarnings: kardex ? kardexShortages(kardex, invoice.id, true) : [] };
    });
    if (!result) return reply.code(404).send({ error: "Factura en borrador no encontrada." });
    return { data: result.issued, dian: providerResult, inventoryWarnings: result.inventoryWarnings };
  }
);

/** GET /v1/invoices — Facturas más recientes con el cliente y el número de líneas (máx. 100). */
/** PDF persistido y protegido por sesión y organización. */
app.get<{ Params: { id: string } }>("/v1/invoices/:id/pdf", { preHandler: requireActor }, async (request, reply) => {
  const invoice = await withOrganizationScope(request.actor!.organizationId, async tx => {
    const found = await tx.invoice.findFirst({
      where: { id: request.params.id },
      include: {
        organization: {
          select: { legalName: true, nit: true, verificationDigit: true, address: true, email: true, logoData: true },
        },
        customer: {
          select: { legalName: true, identificationType: true, identificationNumber: true, address: true, email: true },
        },
        lines: true,
      },
    });
    if (!found || found.status === "DRAFT" || (found.pdfRepresentation && found.pdfVersion >= 6)) return found;
    // Conservar la representación histórica y generar la vista actualizada al consultarla.
    const pdfRepresentation = generateInvoicePdf(found.organization, found.customer, found);
    if (found.pdfRepresentation) return { ...found, pdfRepresentation };
    // Las facturas antiguas sin representación almacenada reciben una copia inicial.
    return tx.invoice.update({
      where: { id: found.id },
      data: { pdfRepresentation, pdfGeneratedAt: new Date(), pdfVersion: 6 },
      include: {
        organization: {
          select: { legalName: true, nit: true, verificationDigit: true, address: true, email: true, logoData: true },
        },
        customer: {
          select: { legalName: true, identificationType: true, identificationNumber: true, address: true, email: true },
        },
        lines: true,
      },
    });
  });
  if (!invoice) return reply.code(404).send({ error: "Factura no encontrada en esta empresa." });
  if (invoice.status === "DRAFT" || !invoice.pdfRepresentation)
    return reply.code(409).send({ error: "La representación PDF estará disponible después de enviar la factura." });
  const name = `${invoice.prefix ?? "FE-"}${invoice.number ?? request.params.id}.pdf`.replace(/[^a-zA-Z0-9._-]/g, "_");
  return reply
    .header("Content-Disposition", `inline; filename="${name}"`)
    .header("Cache-Control", "no-store")
    .type("application/pdf")
    .send(invoice.pdfRepresentation);
});

app.get("/v1/invoices", { preHandler: requireActor }, async request => {
  const actor = request.actor!;
  const data = await withOrganizationScope(actor.organizationId, tx =>
    tx.invoice.findMany({
      include: {
        customer: { select: { legalName: true, identificationNumber: true } },
        _count: { select: { lines: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    })
  );
  return { data };
});

// ─── Documentos soporte (compras a no obligados a facturar) ──────────────────

/**
 * POST /v1/support-documents — Crea un documento soporte en BORRADOR. Body: createSupportDocumentSchema.
 * Roles: OWNER, ADMIN, ACCOUNTANT. El proveedor debe tener isSupplier = true.
 */
app.post(
  "/v1/support-documents",
  { preHandler: allowPermission("purchases.manage") },
  async (request, reply) => {
    const parsed = createSupportDocumentSchema.safeParse(request.body);
    if (!parsed.success)
      return reply.code(422).send({ error: "Documento soporte inválido", details: parsed.error.flatten() });
    const actor = request.actor!;
    const document = await withOrganizationScope(actor.organizationId, async tx => {
      const supplier = await tx.party.findFirst({
        where: { id: parsed.data.supplierId, isSupplier: true },
        select: { id: true },
      });
      if (!supplier) {
        const error = new Error("Proveedor no encontrado en esta organización.") as Error & { statusCode: number };
        error.statusCode = 404;
        throw error;
      }
      const totals = calculateDocumentTotals(parsed.data.lines);
      const created = await tx.supportDocument.create({
        data: {
          organizationId: actor.organizationId,
          supplierId: supplier.id,
          issueDate: parsed.data.issueDate,
          subtotal: totals.subtotal,
          taxTotal: totals.taxTotal,
          total: totals.total,
          lines: {
            create: totals.lines.map(line => ({
              description: line.description,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              taxRate: line.taxRate,
              lineTotal: line.total,
            })),
          },
        },
        include: { lines: true },
      });
      await tx.auditLog.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.sub,
          entity: "SupportDocument",
          entityId: created.id,
          action: "CREATE_DRAFT",
          after: { total: created.total.toString(), lines: created.lines.length },
          ipHash: auditIp(request.ip),
        },
      });
      return created;
    });
    return reply.code(201).send({ data: document });
  }
);

/**
 * POST /v1/support-documents/:id/issue — Contabiliza un documento soporte en borrador.
 *
 * Asiento generado:
 *   Débito  519595 Gastos .............. total − IVA
 *   Débito  240810 IVA descontable ..... IVA (si aplica)
 *   Crédito 220505 Proveedores ......... total
 *
 * Queda con dianStatus = PENDING: la transmisión del CUDS aún no está implementada.
 */
app.post<{ Params: { id: string } }>(
  "/v1/support-documents/:id/issue",
  { preHandler: allowPermission("purchases.manage") },
  async (request, reply) => {
    const actor = request.actor!;
    const result = await withOrganizationScope(actor.organizationId, async tx => {
      const document = await tx.supportDocument.findFirst({
        where: { id: request.params.id, status: "DRAFT" },
        include: { supplier: { select: { legalName: true } } },
      });
      if (!document) return null;
      const accounts = await ensureDefaultAccounts(tx, actor.organizationId);
      const expense = Number(document.total) - Number(document.taxTotal);
      const journalLines = [
        { accountId: accounts["519595"].id, debit: expense, credit: 0, memo: "Gasto por documento soporte" },
        ...(Number(document.taxTotal) > 0
          ? [{ accountId: accounts["240810"].id, debit: Number(document.taxTotal), credit: 0, memo: "IVA descontable" }]
          : []),
        { accountId: accounts["220505"].id, debit: 0, credit: Number(document.total), memo: "Cuenta por pagar" },
      ];
      assertBalanced(journalLines);
      await tx.journalEntry.create({
        data: {
          organizationId: actor.organizationId,
          reference: `DS-${document.id}`,
          date: document.issueDate,
          description: `Documento soporte de ${document.supplier.legalName}`,
          status: "POSTED",
          postedAt: new Date(),
          sourceType: "SupportDocument",
          sourceId: document.id,
          lines: { create: journalLines },
        },
      });
      const issued = await tx.supportDocument.update({
        where: { id: document.id },
        data: { status: "ISSUED", dianStatus: "PENDING" },
      });
      await tx.notification.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.sub,
          kind: "ACTION",
          title: "Documento soporte contabilizado",
          body: `El documento soporte ${issued.id} fue contabilizado y queda pendiente de transmisión mediante el proveedor habilitado.`,
          actionUrl: `/documentos-soporte/${issued.id}`,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.sub,
          entity: "SupportDocument",
          entityId: document.id,
          action: "ISSUE",
          after: { dianStatus: "PENDING", journalReference: `DS-${document.id}` },
          ipHash: auditIp(request.ip),
        },
      });
      return issued;
    });
    if (!result) return reply.code(404).send({ error: "Documento soporte en borrador no encontrado." });
    return {
      data: result,
      message: "Documento soporte contabilizado; la transmisión requiere un proveedor DIAN habilitado.",
    };
  }
);

/** GET /v1/support-documents — Documentos soporte más recientes con el proveedor (máx. 100). */
app.get("/v1/support-documents", { preHandler: requireActor }, async request => {
  const actor = request.actor!;
  const data = await withOrganizationScope(actor.organizationId, tx =>
    tx.supportDocument.findMany({
      include: {
        supplier: { select: { legalName: true, identificationNumber: true } },
        _count: { select: { lines: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    })
  );
  return { data };
});

// ─── Contabilidad ─────────────────────────────────────────────────────────────

/** GET /v1/accounting/journal-entries — Comprobantes contables con sus líneas y cuentas (consulta). */
app.get(
  "/v1/accounting/journal-entries",
  { preHandler: allowPermission("accounting.entries") },
  async request => {
    const actor = request.actor!;
    const data = await withOrganizationScope(actor.organizationId, tx =>
      tx.journalEntry.findMany({
        include: { lines: { include: { account: { select: { code: true, name: true } } } } },
        orderBy: [{ date: "desc" }, { createdAt: "desc" }],
        take: 100,
      })
    );
    return { data };
  }
);

// ─── Notificaciones ───────────────────────────────────────────────────────────

/**
 * GET /v1/notifications — Últimas 50 notificaciones de la organización.
 * OBSERVACIÓN: no filtra por usuario (userId); todos los miembros ven todas. Revisar si debe ser por usuario.
 */
app.get("/v1/notifications", { preHandler: requireActor }, async request => {
  const actor = request.actor!;
  return {
    data: await withOrganizationScope(actor.organizationId, tx =>
      tx.notification.findMany({ orderBy: { createdAt: "desc" }, take: 50 })
    ),
  };
});

/** POST /v1/notifications/:id/read — Marca una notificación como leída. Responde 204 sin contenido. */
app.post<{ Params: { id: string } }>(
  "/v1/notifications/:id/read",
  { preHandler: requireActor },
  async (request, reply) => {
    const actor = request.actor!;
    const notification = await withOrganizationScope(actor.organizationId, tx =>
      tx.notification.updateMany({ where: { id: request.params.id }, data: { readAt: new Date() } })
    );
    if (!notification.count) return reply.code(404).send({ error: "Notificación no encontrada." });
    return reply.code(204).send();
  }
);

// ─── Reporte de facturación ───────────────────────────────────────────────────

registerBillingReportRoutes(app, { auditIp });
registerCollectionRoutes(app, { auditIp });
registerPaymentRoutes(app, { auditIp });
registerQuoteRoutes(app, { auditIp });
registerDeliveryRoutes(app, { auditIp });
registerRecurringRoutes(app, { auditIp });
registerMassSendRoutes(app);
registerDashboardRoutes(app);
registerPortfolioRoutes(app, { auditIp });
registerCommercialRoutes(app, { auditIp });
registerPurchaseRoutes(app, { auditIp });
registerReceivedInvoiceRoutes(app, { auditIp });
registerPayableRoutes(app, { auditIp });
registerPurchaseImportRoutes(app, { auditIp });
registerProductRoutes(app, { auditIp });
registerInventoryRoutes(app, { auditIp });
registerInventoryPolicyRoutes(app, { auditIp });
registerCostingRoutes(app, { auditIp });
registerKardexRoutes(app, { auditIp });
registerBankRoutes(app, { auditIp });
registerPayrollRoutes(app, { auditIp });
registerLedgerRoutes(app, { auditIp });
registerStatementRoutes(app);
registerCatalogRoutes(app, { auditIp });
registerInvoicePrintRoutes(app);
registerBillingTaxReportRoutes(app, { auditIp });
registerPosRoutes(app, { auditIp });
registerUserRoutes(app, { auditIp, devLogin: !isProduction && process.env.BETEL_ALLOW_INSECURE_DEV_AUTH === "true" });
registerTaxCatalogRoutes(app, { auditIp });

// ─── Arranque ─────────────────────────────────────────────────────────────────

// La API se mantiene interna: Next la publica a través de localhost:3000 durante el desarrollo.
const port = Number(process.env.BETEL_API_PORT ?? 4000);
const host = process.env.BETEL_API_HOST ?? "127.0.0.1";
await app.listen({ port, host });
// Generación automática de facturas recurrentes (al arrancar y cada hora).
startRecurringScheduler(app.log);
