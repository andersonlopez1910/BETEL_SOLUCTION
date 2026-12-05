import { z } from "zod";

export const financialFrameworks = {
  GRUPO_1: "Grupo 1 – NIIF Plenas",
  GRUPO_2: "Grupo 2 – NIIF para las PYMES",
  GRUPO_3: "Grupo 3 – Norma de información financiera para microempresas",
} as const;

export const inventorySystems = { PERMANENTE: "Inventario permanente", PERIODICO: "Inventario periódico" } as const;
export const inventoryMethods = {
  PROMEDIO_PONDERADO: "Promedio ponderado",
  FIFO: "PEPS / FIFO",
  IDENTIFICACION_ESPECIFICA: "Identificación específica",
} as const;
export const negativeStockOptions = {
  BLOQUEAR: "No permitir",
  ADVERTIR: "Permitir con advertencia",
  PERMITIR: "Permitir",
} as const;

const commonAccounts = {
  inventario: "Cuenta de inventario",
  costoVentas: "Cuenta de costo de ventas",
  devolucionesCompras: "Cuenta de devoluciones en compras",
};
export const inventoryAccounts = {
  PERMANENTE: {
    ...commonAccounts,
    ajustePositivo: "Cuenta de ajustes positivos",
    ajusteNegativo: "Cuenta de ajustes negativos",
    deterioro: "Cuenta de deterioro",
    reversionDeterioro: "Cuenta de reversión de deterioro",
    consumoDirecto: "Cuenta de costo o gasto directo",
  },
  PERIODICO: {
    ...commonAccounts,
    compras: "Cuenta de compras",
    descuentosCompras: "Cuenta de descuentos en compras",
    ajustes: "Cuenta de ajustes de inventario",
    consumoDirecto: "Cuenta de costo o gasto directo",
  },
};

export const financialFrameworkSchema = z.enum(["GRUPO_1", "GRUPO_2", "GRUPO_3"]);
export const inventoryPolicySchema = z
  .object({
    sistema: z.enum(["PERMANENTE", "PERIODICO"]),
    metodo: z.enum(["PROMEDIO_PONDERADO", "FIFO", "IDENTIFICACION_ESPECIFICA"]),
    cuentas: z.record(z.string(), z.string().uuid()),
    stockNegativo: z.enum(["BLOQUEAR", "ADVERTIR", "PERMITIR"]),
    multiplesBodegas: z.boolean(),
    lotes: z.boolean(),
    seriales: z.boolean(),
    vencimientos: z.boolean(),
    diasAlerta: z.array(z.number().int().min(1).max(365)).max(20),
    evaluarDeterioro: z.boolean(),
    bloquearPeriodosCerrados: z.boolean(),
    fechaEfectiva: z.iso.date(),
  })
  .superRefine((policy, ctx) => {
    const allowed = Object.keys(inventoryAccounts[policy.sistema]);
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if (Object.keys(policy.cuentas).some(key => !allowed.includes(key)))
      issue("Hay cuentas incompatibles con el sistema elegido.");
    const required = allowed.filter(key => {
      if (key === "reversionDeterioro" || key === "consumoDirecto") return false;
      if (key === "deterioro") return policy.evaluarDeterioro;
      return true;
    });
    if (required.some(key => !Object.hasOwn(policy.cuentas, key))) issue("Selecciona todas las cuentas obligatorias.");
    if (policy.cuentas.inventario && policy.cuentas.inventario === policy.cuentas.costoVentas)
      issue("La cuenta de inventario y la cuenta de costo de ventas deben ser diferentes.");
    if (policy.metodo === "IDENTIFICACION_ESPECIFICA" && !policy.seriales)
      issue("La identificación específica requiere control por serial.");
    if (policy.vencimientos && (!policy.lotes || !policy.diasAlerta.length))
      issue("Los vencimientos requieren control por lotes y plazos de alerta.");
  });

export type FinancialFramework = z.infer<typeof financialFrameworkSchema>;
export type InventoryPolicy = z.infer<typeof inventoryPolicySchema>;
