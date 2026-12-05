import type { AccountCatalog } from "./account-catalogs";

type Guidance = {
  concept: string;
  purpose: string;
  debit: string;
  credit: string;
};

const classes: Record<string, Guidance> = {
  "1": {
    concept: "Recursos y derechos controlados por la entidad de los que se esperan beneficios económicos.",
    purpose: "Identificar los recursos disponibles, los derechos de cobro y los bienes que la entidad utiliza.",
    debit: "Reconocer o aumentar un activo.",
    credit: "Reducir o dar de baja un activo por cobro, consumo, enajenación u otra salida.",
  },
  "2": {
    concept: "Obligaciones presentes que surgen de hechos pasados y cuya liquidación exige entregar recursos.",
    purpose: "Identificar lo que la entidad adeuda, a quién y por qué concepto.",
    debit: "Reducir la obligación al pagarla, compensarla o revertirla.",
    credit: "Reconocer una obligación nueva o aumentar una existente.",
  },
  "3": {
    concept: "Participación residual en los activos después de deducir los pasivos.",
    purpose: "Mostrar el capital, las reservas y los resultados que integran los recursos propios.",
    debit: "Reflejar disminuciones del patrimonio, como distribuciones o pérdidas, según el rubro.",
    credit: "Reflejar aumentos del patrimonio, como aportes o resultados positivos, según el rubro.",
  },
  "4": {
    concept: "Incrementos de beneficios económicos distintos de las aportaciones de los propietarios o asociados.",
    purpose: "Identificar el origen del rendimiento generado en el período.",
    debit: "Revertir o reducir ingresos previamente reconocidos cuando corresponda.",
    credit: "Reconocer los ingresos devengados que correspondan a la partida.",
  },
  "5": {
    concept: "Disminuciones de beneficios económicos reconocidas en el resultado del período.",
    purpose: "Identificar los recursos consumidos en actividades administrativas, de ventas u otras operaciones.",
    debit: "Reconocer el gasto al incurrir en él.",
    credit: "Registrar una reversión o corrección, o trasladar el saldo al cierre.",
  },
  "6": {
    concept: "Costos vinculados a los bienes vendidos o a los servicios prestados.",
    purpose: "Medir el costo asociado a la actividad que genera ingresos.",
    debit: "Reconocer el costo que corresponde al período, según la partida y la política de inventarios.",
    credit: "Revertir, corregir o cerrar el costo registrado, según proceda.",
  },
  "7": {
    concept: "Costos de los recursos usados en producir bienes o prestar servicios.",
    purpose: "Acumular los costos de producción u operación antes de asignarlos a su destino.",
    debit: "Acumular materiales, mano de obra u otros costos atribuibles.",
    credit: "Trasladar el costo acumulado a inventarios o al costo correspondiente, o revertirlo.",
  },
  "8": {
    concept: "Partidas de control o revelación de naturaleza deudora.",
    purpose: "Dar seguimiento a derechos contingentes y otros conceptos de control cuando corresponda.",
    debit: "Incorporar o aumentar la partida de control deudora.",
    credit: "Cancelar o disminuir la partida de control deudora.",
  },
  "9": {
    concept: "Partidas de control o revelación de naturaleza acreedora.",
    purpose: "Dar seguimiento a responsabilidades contingentes y otros conceptos de control cuando corresponda.",
    debit: "Cancelar o disminuir la partida de control acreedora.",
    credit: "Incorporar o aumentar la partida de control acreedora.",
  },
};

const sectorPurpose: Partial<Record<string, Record<string, string>>> = {
  comercial: {
    "13": "Controlar los derechos de cobro frente a clientes y otros deudores.",
    "14": "Controlar el valor de las existencias adquiridas o producidas para su venta o consumo.",
    "22": "Controlar las deudas con los proveedores de bienes o servicios.",
    "41": "Identificar el origen de los ingresos de la actividad comercial principal.",
  },
  cooperativo: {
    "14": "Controlar la cartera de créditos de la entidad solidaria por modalidad y estado.",
    "21": "Controlar los recursos captados de asociados u otros depositantes y pendientes de devolución.",
    "26": "Hacer seguimiento a los recursos con destinación social o mutual y a su aplicación.",
    "31": "Identificar los aportes sociales incluidos en el patrimonio conforme al marco aplicable.",
  },
  salud: {
    "13": "Identificar los derechos de cobro de la entidad, incluida la cartera por servicios de salud cuando corresponda.",
    "41": "Identificar los ingresos ordinarios de las entidades del sistema de salud por la actividad que los origina.",
    "61": "Identificar el costo de la atención en salud por el concepto que lo genera.",
  },
};

const cash: Guidance = {
  concept: "Efectivo disponible en caja para recaudos y pagos.",
  purpose: "Controlar las entradas, salidas y existencias de efectivo bajo custodia de la entidad.",
  debit: "Registrar el efectivo que entra a caja.",
  credit: "Registrar pagos en efectivo, consignaciones a bancos u otras salidas de caja.",
};

type Account = { code: string; name: string; level: string; nature?: "DEBIT" | "CREDIT" };

export function accountGuidance(account: Account, path: Account[], catalog: AccountCatalog | null): Guidance {
  const { code, name, level, nature } = account;
  const base = classes[code[0]!] ?? classes["1"]!;
  const sector = catalog?.startsWith("salud-") ? "salud" : (catalog ?? "comercial");
  const sectorUse = sectorPurpose[sector]?.[code.slice(0, 2)];
  if (level === "CLASS") return base;

  const parent = path.at(-2);
  const relation = parent ? ` dentro de «${parent.name}»` : "";
  const normalized = name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase();
  const inheritedName = path
    .slice(1)
    .map(item => item.name)
    .join(" ")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase();
  const cashCode = sector === "salud" ? "110101" : "110505";
  const details = level === "GROUP" ? "Agrupación" : "Partida";
  const guide = {
    ...base,
    concept: `${details} que identifica «${name}»${relation}.`,
    purpose:
      sectorUse ??
      (level === "GROUP"
        ? "Consolidar los saldos de las cuentas de este grupo para consultar el rubro en conjunto."
        : `Desglosar el saldo de ${parent ? `«${parent.name}»` : "su rubro"} por el concepto identificado con este código.`),
  };

  if (code === cashCode || (sector !== "salud" && code === "1105" && normalized === "CAJA")) return cash;
  if (/^CAJA(S)? MENOR(ES)?\b/.test(normalized)) {
    return {
      concept: "Fondo de efectivo asignado a pagos menores.",
      purpose: "Controlar el importe autorizado del fondo y su disponibilidad.",
      debit: "Registrar la constitución o el aumento autorizado del fondo.",
      credit: "Registrar la reducción o cancelación del fondo conforme al procedimiento de caja menor.",
    };
  }

  const marker = normalized.match(/\((DB|CR)\)/)?.[1];
  if (/POR (?:EL )?CONTRA(?:RIO)?\b/.test(inheritedName) && /^[89]/.test(code)) {
    const debit = marker ? marker === "DB" : code[0] === "9";
    return {
      ...guide,
      purpose: "Compensar la partida de orden o revelación asociada mediante su contrapartida de control.",
      debit: debit ? "Aumentar la contrapartida de control." : "Disminuir o cancelar la contrapartida de control.",
      credit: debit ? "Disminuir o cancelar la contrapartida de control." : "Aumentar la contrapartida de control.",
    };
  }
  if (
    code[0] === "1" &&
    /DEPRECIACION ACUMULADA|AMORTIZACION ACUMULADA|DETERIORO|AGOTAMIENTO ACUMULADO/.test(inheritedName)
  ) {
    return {
      ...guide,
      purpose: "Mostrar el ajuste acumulado que reduce el importe del activo relacionado.",
      debit: "Reducir el ajuste al dar de baja el activo o al reconocer una reversión admitida.",
      credit: "Aumentar el ajuste acumulado que reduce el valor en libros del activo.",
    };
  }
  if (code[0] === "4" && /DEVOLUCIONES|REBAJAS|DESCUENTOS EN VENTAS/.test(inheritedName)) {
    return {
      ...guide,
      purpose: "Identificar las reducciones del ingreso por las operaciones de este rubro.",
      debit: "Reconocer la devolución, rebaja o descuento que reduce el ingreso.",
      credit: "Revertir o cerrar el ajuste que redujo el ingreso.",
    };
  }

  const defaultDebit = /^[15678]/.test(code);
  const indicatedDebit = nature ? nature === "DEBIT" : marker ? marker === "DB" : defaultDebit;
  if (indicatedDebit !== defaultDebit) {
    return {
      ...guide,
      debit: indicatedDebit
        ? "Aumentar el saldo deudor de esta partida."
        : "Disminuir el saldo acreedor de esta partida.",
      credit: indicatedDebit
        ? "Disminuir el saldo deudor de esta partida."
        : "Aumentar el saldo acreedor de esta partida.",
    };
  }
  if ((/^13/.test(code) && sector !== "cooperativo") || (/^14/.test(code) && sector === "cooperativo")) {
    return {
      ...guide,
      debit: "Reconocer o aumentar el derecho de cobro de este rubro.",
      credit: "Reducir el derecho de cobro cuando se recauda, se compensa o se da de baja.",
    };
  }
  if ((/^14/.test(code) && sector !== "cooperativo") || (/^13/.test(code) && sector === "cooperativo")) {
    return {
      ...guide,
      debit: "Reconocer entradas o aumentos de existencias cuando proceda.",
      credit: "Registrar salidas, consumo o bajas de existencias según el sistema de inventarios.",
    };
  }
  if (sector === "cooperativo" && code.startsWith("21")) {
    return {
      ...guide,
      debit: "Reducir el depósito pendiente por retiro, devolución o cancelación.",
      credit: "Reconocer o aumentar el depósito recibido de los asociados u otros depositantes.",
    };
  }
  if (/^3/.test(code) && /RESULTADOS|EXCEDENTES|PERDIDAS|OTRO RESULTADO INTEGRAL/.test(inheritedName)) {
    return {
      ...guide,
      debit: "Reflejar pérdidas o disminuciones del componente patrimonial, según el hecho que las origina.",
      credit: "Reflejar utilidades, excedentes o aumentos del componente patrimonial, según corresponda.",
    };
  }
  return guide;
}
