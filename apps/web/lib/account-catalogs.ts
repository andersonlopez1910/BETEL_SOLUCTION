export const healthSource = "https://www.supersalud.gov.co/es-co/normatividad/circular-unica";

export const accountCatalogs = {
  comercial: {
    title: "PUC de comerciantes · referencia histórica",
    description:
      "Bajo NIIF, cada entidad define su propia codificación. Referencia histórica del PUC de comerciantes según la tabla AT FT001-10 (2017.01).",
    source:
      "https://www.supersociedades.gov.co/documents/107391/831530/Decreto%2B2650%2Bdel%2B29%2Bde%2Bdiciembre%2Bde%2B1993.pdf/4c2f354e-2505-e1a1-10c9-b5e10e0da0f2?download=true",
    load: () => import("./account-catalogs/comercial.json"),
  },
  cooperativo: {
    title: "Catálogo único de información financiera · Supersolidaria",
    description:
      "Catálogo con fines de supervisión para organizaciones del sector solidario. Se muestran los códigos oficiales de seis dígitos.",
    source: "https://www.supersolidaria.gov.co/es/node/1934",
    load: () => import("./account-catalogs/cooperativo.json"),
  },
  "salud-1": {
    title: "Supersalud · AT FT001-01 · Grupo 1",
    description: "Catálogo de información financiera con fines de supervisión. Versión 2026.01.",
    source: healthSource,
    load: () => import("./account-catalogs/salud-1.json"),
  },
  "salud-2": {
    title: "Supersalud · AT FT001-02 · Grupo 2",
    description: "Catálogo de información financiera con fines de supervisión. Versión 2026.01.",
    source: healthSource,
    load: () => import("./account-catalogs/salud-2.json"),
  },
  "salud-3": {
    title: "Supersalud · AT FT001-03 · Grupo 3",
    description: "Catálogo de información financiera con fines de supervisión. Versión 2026.01.",
    source: healthSource,
    load: () => import("./account-catalogs/salud-3.json"),
  },
};

export type AccountCatalog = keyof typeof accountCatalogs;
