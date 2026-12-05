import { financialFrameworkSchema, inventoryPolicySchema } from "@betel/contracts/inventory-policy";
import { withOrganizationScope } from "@betel/db";
import type { Prisma } from "@betel/db";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { allowPermission, requireActor } from "./auth.js";

const select = { financialFramework: true, inventoryPolicy: true } as const;
const reason = z.string().trim().min(5, "Escribe el motivo del cambio.").max(500);
const frameworkInput = z.object({ financialFramework: financialFrameworkSchema, motivo: reason });
const policyInput = z.object({ inventoryPolicy: inventoryPolicySchema, motivo: reason });

export async function readInventoryPolicy(tx: Prisma.TransactionClient, organizationId: string) {
  const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select });
  return inventoryPolicySchema.safeParse(org.inventoryPolicy).data;
}

export const inventoryValuationMethods = {
  PROMEDIO_PONDERADO: "WEIGHTED_AVERAGE",
  FIFO: "FIFO",
  IDENTIFICACION_ESPECIFICA: "SPECIFIC_IDENTIFICATION",
} as const;

export const inventoryTrackedProduct = {
  kind: "PRODUCT",
  OR: [{ inheritInventoryPolicy: false }, { inventoryConfig: { is: { controlled: true } } }],
} satisfies Prisma.ProductWhereInput;

export async function lockInventoryPolicy(tx: Prisma.TransactionClient, organizationId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`inventory-policy:${organizationId}`}))`;
}

export function registerInventoryPolicyRoutes(app: FastifyInstance, { auditIp }: { auditIp: (ip: string) => string }) {
  app.get("/v1/organization/inventory-policy", { preHandler: requireActor }, async request => {
    const { organizationId } = request.actor!;
    return withOrganizationScope(organizationId, async tx => ({
      data: await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select }),
      accounts: await tx.account.findMany({
        where: { organizationId, active: true, code: { not: "" } },
        select: { id: true, code: true, name: true },
        orderBy: { code: "asc" },
      }),
    }));
  });

  app.put(
    "/v1/organization/inventory-policy",
    { preHandler: allowPermission("settings.manage") },
    async (request, reply) => {
      const parsed = (
        request.body && Object.hasOwn(request.body, "financialFramework") ? frameworkInput : policyInput
      ).safeParse(request.body);
      if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message });
      const { motivo, ...change } = parsed.data;
      const { organizationId, sub } = request.actor!;
      return withOrganizationScope(organizationId, async tx => {
        await lockInventoryPolicy(tx, organizationId);
        const before = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select });
        if ("inventoryPolicy" in change) {
          if (!before.financialFramework)
            return reply.code(422).send({ error: "Configura primero el marco de información financiera." });
          const ids = [...new Set(Object.values(change.inventoryPolicy.cuentas))];
          const count = await tx.account.count({ where: { organizationId, id: { in: ids }, active: true } });
          if (count !== ids.length)
            return reply.code(422).send({ error: "Selecciona cuentas activas del plan contable de la organización." });
          const previous = inventoryPolicySchema.safeParse(before.inventoryPolicy).data;
          const changedAccounts = previous
            ? Object.keys({ ...previous.cuentas, ...change.inventoryPolicy.cuentas }).filter(
                key =>
                  previous.cuentas[key] !== change.inventoryPolicy.cuentas[key] &&
                  (key !== "consumoDirecto" || Boolean(previous.cuentas[key]))
              )
            : [];
          if (
            previous &&
            (previous.sistema !== change.inventoryPolicy.sistema ||
              previous.metodo !== change.inventoryPolicy.metodo ||
              previous.fechaEfectiva !== change.inventoryPolicy.fechaEfectiva ||
              changedAccounts.length > 0)
          ) {
            const moved = await tx.product.count({
              where: {
                organizationId,
                inheritInventoryPolicy: true,
                OR: [
                  { purchaseLines: { some: {} } },
                  { invoiceLines: { some: { invoice: { status: { not: "DRAFT" } } } } },
                  { inventoryLines: { some: {} } },
                ],
              },
            });
            if (moved)
              return reply
                .code(409)
                .send({
                  error:
                    "Ya hay movimientos con esta política. Cambiar sistema, método, fecha o cuentas requiere una transición contable.",
                });
          }
        }
        const data = await tx.organization.update({ where: { id: organizationId }, data: change, select });
        await tx.auditLog.create({
          data: {
            organizationId,
            userId: sub,
            entity: "Organization",
            entityId: organizationId,
            action: "inventoryPolicy" in change ? "INVENTORY_POLICY" : "FINANCIAL_FRAMEWORK",
            before,
            after: { ...data, motivo },
            ipHash: auditIp(request.ip),
          },
        });
        return { data };
      });
    }
  );
}
