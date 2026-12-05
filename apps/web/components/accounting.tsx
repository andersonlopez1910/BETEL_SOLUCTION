/**
 * Módulo "Contabilidad" (/contabilidad): pestañas Cuentas contables (árbol PUC con búsqueda por código y nombre,
 * expandir todo, descarga en Excel y panel para ver, crear, editar o eliminar la cuenta elegida) y Más procesos
 * (balance de prueba, libro diario, comprobante contable manual y accesos a otros procesos contables).
 * API: apps/api/src/ledger.ts; estructura del PUC en apps/api/src/puc.ts. Ver docs/contabilidad.md.
 */
"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { accountCatalogs, type AccountCatalog } from "../lib/account-catalogs";
import { accountGuidance } from "../lib/account-guidance";
import { apiDelete, apiPost, apiPut } from "../lib/api";
import { exportReport, type ReportColumn } from "../lib/report-export";
import { money, ReportStatus, useReport, useSession } from "./billing-report-common";
import { ProcessGroups, VoucherCategories } from "./ledger-processes";

const tabs = [
  ["cuentas", "Cuentas contables"],
  ["procesos", "Tipos de comprobantes"],
  ["parametros", "Parámetros"],
] as const;

export function AccountingModule() {
  const requested = useSearchParams().get("tab");
  const [slug] = tabs.find(([tab]) => tab === requested) ?? tabs[0];
  return (
    <div className="page-content">
      <nav className="report-tabs" aria-label="Contabilidad">
        {tabs.map(([tab, name]) => (
          <Link
            key={tab}
            href={`/contabilidad?tab=${tab}`}
            scroll={false}
            aria-current={tab === slug ? "page" : undefined}
            className={tab === slug ? "active" : undefined}
          >
            {name}
          </Link>
        ))}
      </nav>
      {slug === "cuentas" ? <ChartOfAccounts /> : slug === "procesos" ? <VoucherCategories /> : <ProcessGroups />}
    </div>
  );
}

type ChartNode = {
  code: string;
  name: string;
  id: string | null;
  level: "CLASS" | "GROUP" | "ACCOUNT" | "SUBACCOUNT" | "AUXILIARY" | "DETAIL";
  nature: "DEBIT" | "CREDIT";
  source: "PUC" | "ORG";
  active: boolean;
  system: boolean;
  hasChildren: boolean;
  postable: boolean;
  movements: number;
  debits: string;
  credits: string;
  balance: string;
};

type CatalogNode = Pick<ChartNode, "code" | "name" | "level" | "hasChildren"> & {
  officialCode: string;
};

const catalogLevels = { 1: "CLASS", 2: "GROUP", 4: "ACCOUNT", 6: "SUBACCOUNT" } as const;

const levelLabels: Record<ChartNode["level"], string> = {
  CLASS: "Clase",
  GROUP: "Grupo",
  ACCOUNT: "Cuenta",
  SUBACCOUNT: "Subcuenta",
  AUXILIARY: "Auxiliar",
  DETAIL: "Subcuenta del auxiliar",
};
const childLabel: Partial<Record<ChartNode["level"], string>> = {
  GROUP: "cuenta",
  ACCOUNT: "subcuenta",
  SUBACCOUNT: "auxiliar",
};
const parentOf = (code: string) => (code.length <= 1 ? null : code.length === 2 ? code.slice(0, 1) : code.slice(0, -2));
const depth = (code: string) => ({ 1: 0, 2: 1, 4: 2, 6: 3, 8: 4, 10: 5 })[code.length] ?? 4;

const exportColumns: ReportColumn<ChartNode>[] = [
  { header: "Código", value: node => node.code },
  { header: "Cuenta contable", value: node => node.name },
  { header: "Nivel", value: node => levelLabels[node.level] },
  { header: "Naturaleza", value: node => (node.nature === "DEBIT" ? "Débito" : "Crédito") },
  { header: "Origen", value: node => (node.source === "PUC" ? "PUC" : "Organización") },
  { header: "Estado", value: node => (node.active ? "Activa" : "Inactiva") },
  { header: "Débitos", value: node => node.debits, money: true },
  { header: "Créditos", value: node => node.credits, money: true },
  { header: "Saldo", value: node => node.balance, money: true },
];

const catalogColumns: ReportColumn<CatalogNode>[] = [
  { header: "Código", value: node => node.officialCode },
  { header: "Cuenta contable", value: node => node.name },
  { header: "Nivel", value: node => levelLabels[node.level] },
];

function ChartOfAccounts() {
  const [sector, setSector] = useState<"comercial" | "cooperativo" | "salud">("comercial");
  const settings = useReport<{ data: { financialFramework: string | null } }>(
    sector === "salud" ? "/v1/organization/inventory-policy" : null
  );
  const framework = settings.data?.data.financialFramework;
  const healthCatalog = framework === "GRUPO_1" ? "salud-1" : framework === "GRUPO_3" ? "salud-3" : "salud-2";
  const catalog: AccountCatalog = sector === "salud" ? healthCatalog : sector;

  return (
    <section className="panel accounting-panel">
      <div className="accounting-catalog-toolbar">
        <div>
          <h2>Plan de cuentas</h2>
          <p>Consulta el catálogo de cuentas por sector.</p>
        </div>
        <div className="accounting-catalog-controls">
          <label className="field">
            Sector económico
            <select value={sector} onChange={event => setSector(event.target.value as typeof sector)}>
              <option value="comercial">Comercial</option>
              <option value="cooperativo">Cooperativo</option>
              <option value="salud">Salud</option>
            </select>
          </label>
        </div>
      </div>
      {sector === "salud" && (!settings.data || settings.error) ? (
        <ReportStatus loading={!settings.error} error={settings.error} />
      ) : (
        <AccountChart key={catalog} catalog={catalog} />
      )}
    </section>
  );
}

function AccountChart({ catalog }: { catalog: AccountCatalog | null }) {
  const { company, canExport, canAccounting: canEdit } = useSession();
  const accountParam = useSearchParams().get("account") ?? "";
  const linkedAccount = catalog === "comercial" ? accountParam : "";
  const report = useReport<{ data: ChartNode[] }>(catalog ? null : "/v1/accounting/chart");
  const sectorReport = useReport<{ data: { sector: AccountCatalog; code: string; name: string }[] }>(
    catalog ? "/v1/accounting/sector-accounts" : null
  );
  const [catalogData, setCatalogData] = useState<{ nodes?: CatalogNode[]; error?: string }>({});
  const reference = catalog ? accountCatalogs[catalog] : null;
  useEffect(() => {
    if (!reference) return;
    let cancelled = false;
    reference
      .load()
      .then(({ default: rows }) => {
        if (cancelled) return;
        const parents = new Set(rows.map(([code]) => parentOf(code!)));
        setCatalogData({
          nodes: rows.map(([code, name]) => ({
            code: code!,
            name: name!,
            level: catalogLevels[code!.length as keyof typeof catalogLevels],
            hasChildren: parents.has(code!),
            officialCode: catalog === "cooperativo" ? code!.padEnd(6, "0") : code!,
          })),
        });
      })
      .catch(() => {
        if (!cancelled) setCatalogData({ error: "No se pudo cargar el catálogo de cuentas." });
      });
    return () => {
      cancelled = true;
    };
  }, [catalog, reference]);
  const nodes = useMemo(() => {
    if (!catalog) return report.data?.data ?? [];
    const official = catalogData.nodes ?? [];
    const custom = (sectorReport.data?.data ?? []).filter(row => row.sector === catalog);
    const parents = new Set(custom.map(row => parentOf(row.code)));
    return [
      ...official.map(item => ({ ...item, hasChildren: item.hasChildren || parents.has(item.code) })),
      ...custom.map(item => ({
        code: item.code,
        officialCode: item.code,
        name: item.name,
        level: (item.code.length === 8 ? "AUXILIARY" : "DETAIL") as ChartNode["level"],
        hasChildren: parents.has(item.code),
      })),
    ].sort((a, b) => a.code.localeCompare(b.code));
  }, [catalog, catalogData.nodes, report.data, sectorReport.data]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [codeSearch, setCodeSearch] = useState(linkedAccount);
  const [nameSearch, setNameSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(linkedAccount || null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const byCode = useMemo(() => new Map(nodes.map(node => [node.code, node])), [nodes]);
  useEffect(() => {
    if (!linkedAccount) return;
    setCodeSearch(linkedAccount);
    setSelected(linkedAccount);
  }, [linkedAccount]);
  const filtering = Boolean(codeSearch.trim() || nameSearch.trim());

  // Con búsqueda: las coincidencias y sus ancestros, todo expandido. Sin búsqueda: según lo expandido.
  const visible = useMemo(() => {
    if (filtering) {
      const code = codeSearch.trim();
      const name = nameSearch.trim().toLowerCase();
      const matches = nodes.filter(
        node =>
          (!code || node.code.startsWith(code) || ("officialCode" in node && node.officialCode.startsWith(code))) &&
          (!name || node.name.toLowerCase().includes(name))
      );
      const keep = new Set<string>();
      for (const match of matches) {
        let current: string | null = match.code;
        while (current) {
          keep.add(current);
          current = parentOf(current);
        }
      }
      return nodes.filter(node => keep.has(node.code));
    }
    return nodes.filter(node => {
      let parent = parentOf(node.code);
      while (parent) {
        if (!expanded.has(parent)) return false;
        parent = parentOf(parent);
      }
      return true;
    });
  }, [nodes, expanded, filtering, codeSearch, nameSearch]);

  const allExpanded = nodes.length > 0 && nodes.filter(node => node.hasChildren).every(node => expanded.has(node.code));
  const toggle = (code: string) => {
    const next = new Set(expanded);
    if (next.has(code)) next.delete(code);
    else next.add(code);
    setExpanded(next);
  };
  const download = async () => {
    try {
      const document = {
        company,
        title: reference?.title ?? "Plan de cuentas de la organización",
        period: { from: null, to: null },
        filters: [],
        totals: [["Registros", String(nodes.length)]] as [string, string][],
        fileName: catalog ? `plan-de-cuentas-${catalog}` : "plan-de-cuentas",
      };
      if (catalog) {
        await exportReport("xlsx", { ...document, columns: catalogColumns, rows: nodes as CatalogNode[] });
      } else {
        await exportReport("xlsx", { ...document, columns: exportColumns, rows: report.data?.data ?? [] });
      }
    } catch (error) {
      setNotice({ kind: "error", text: (error as Error).message });
    }
  };
  const node = selected ? (byCode.get(selected) ?? null) : null;
  const path = node
    ? [1, 2, 4, 6, 8, 10].flatMap(length => {
        if (length > node.code.length) return [];
        const ancestor = byCode.get(node.code.slice(0, length));
        return ancestor ? [ancestor] : [];
      })
    : [];

  return (
    <>
      <div className="accounting-head">
        <div className="accounting-catalog-heading">
          <h3>{reference?.title ?? "Cuentas de la organización"}</h3>
          {reference && (
            <p>
              {reference.description}{" "}
              <a href={reference.source} target="_blank" rel="noreferrer">
                Ver fuente oficial
              </a>
            </p>
          )}
        </div>
        <span className="collections-spacer" />
        <button
          type="button"
          className="secondary"
          onClick={download}
          disabled={!canExport || !nodes.length}
          title={canExport ? undefined : "Tu rol no permite descargar"}
        >
          ⤓ Descargar Excel
        </button>
      </div>
      {notice && (
        <p className={notice.kind === "ok" ? "collections-notice" : "collections-notice is-error"} role="status">
          {notice.text}
        </p>
      )}
      <ReportStatus
        loading={catalog ? !catalogData.nodes && !catalogData.error : report.loading && !report.data}
        error={catalog ? catalogData.error : report.error}
      />
      {catalog && <ReportStatus loading={sectorReport.loading && !sectorReport.data} error={sectorReport.error} />}
      {(catalog ? catalogData.nodes : report.data) && (
        <div className="accounting-layout">
          <div className="accounting-tree">
            <button
              type="button"
              className="report-link accounting-expand"
              disabled={filtering}
              onClick={() =>
                setExpanded(
                  allExpanded ? new Set() : new Set(nodes.filter(item => item.hasChildren).map(item => item.code))
                )
              }
            >
              {allExpanded ? "⌃ Contraer todos los detalles" : "⌄ Expandir todos los detalles"}
            </button>
            <table className="accounting-table">
              <thead>
                <tr>
                  <th>Código</th>
                  <th>Cuenta contable</th>
                </tr>
                <tr className="accounting-search">
                  <th>
                    <span className="collections-search">
                      <span aria-hidden="true">⌕</span>
                      <input
                        value={codeSearch}
                        onChange={event => setCodeSearch(event.target.value.replace(/\D/g, ""))}
                        placeholder="Buscar por código"
                        aria-label="Buscar por código"
                        inputMode="numeric"
                      />
                    </span>
                  </th>
                  <th>
                    <span className="collections-search">
                      <span aria-hidden="true">⌕</span>
                      <input
                        value={nameSearch}
                        onChange={event => setNameSearch(event.target.value)}
                        placeholder="Buscar por cuenta contable"
                        aria-label="Buscar por cuenta contable"
                      />
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map(item => (
                  <tr
                    key={item.code}
                    className={`${item.code === selected ? "is-selected" : ""} ${"active" in item && !item.active ? "is-cancelled" : ""}`}
                    onClick={() => setSelected(item.code)}
                  >
                    <td style={{ paddingLeft: 10 + depth(item.code) * 14 }}>
                      {item.hasChildren ? (
                        <button
                          type="button"
                          className="accounting-caret"
                          aria-label={`${expanded.has(item.code) || filtering ? "Contraer" : "Expandir"} ${item.code}`}
                          aria-expanded={expanded.has(item.code) || filtering}
                          onClick={event => {
                            event.stopPropagation();
                            if (!filtering) toggle(item.code);
                          }}
                        >
                          {expanded.has(item.code) || filtering ? "▾" : "▸"}
                        </button>
                      ) : (
                        <span className="accounting-caret-space" />
                      )}
                      {"officialCode" in item ? item.officialCode : item.code}
                    </td>
                    <td>
                      <button type="button" className="accounting-name" onClick={() => setSelected(item.code)}>
                        {item.name}
                      </button>
                      {"source" in item && item.source === "ORG" && !item.system && (
                        <small className="accounting-tag">propia</small>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!visible.length && <p className="report-message">No hay cuentas con esa búsqueda.</p>}
          </div>
          <div className="accounting-detail">
            {node && "officialCode" in node ? (
              <>
                <p className="eyebrow">{levelLabels[node.level]}</p>
                <h3>
                  {node.officialCode} · {node.name}
                </h3>
                <dl className="accounting-catalog-path">
                  {path.map(
                    ancestor =>
                      "officialCode" in ancestor && (
                        <div key={ancestor.code}>
                          <dt>{levelLabels[ancestor.level]}</dt>
                          <dd>
                            {ancestor.officialCode} · {ancestor.name}
                          </dd>
                        </div>
                      )
                  )}
                </dl>
                {catalog && canEdit && sectorReport.data && (node.code.length === 6 || node.code.length === 8) && (
                  <SectorAccountForm
                    key={node.code}
                    node={node}
                    catalog={catalog}
                    onCreated={code => {
                      sectorReport.reload();
                      setSelected(code);
                      setExpanded(current => new Set([...current, node.code]));
                      setNotice({ kind: "ok", text: `Cuenta ${code} creada.` });
                    }}
                  />
                )}
                <AccountGuidance node={node} path={path} catalog={catalog} />
              </>
            ) : node ? (
              <AccountDetail
                key={node.code}
                node={node}
                path={path}
                canEdit={canEdit}
                onChanged={(text, code) => {
                  setNotice({ kind: "ok", text });
                  report.reload();
                  if (code) {
                    setSelected(code);
                    const next = new Set(expanded);
                    let parent = parentOf(code);
                    while (parent) {
                      next.add(parent);
                      parent = parentOf(parent);
                    }
                    setExpanded(next);
                  }
                }}
                onDeleted={text => {
                  setNotice({ kind: "ok", text });
                  setSelected(parentOf(node.code));
                  report.reload();
                }}
              />
            ) : (
              <p className="accounting-empty">
                {catalog
                  ? "Selecciona una cuenta para ver su clasificación."
                  : "Selecciona una cuenta para consultar sus movimientos o editarla."}
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function SectorAccountForm({
  node,
  catalog,
  onCreated,
}: {
  node: CatalogNode;
  catalog: AccountCatalog;
  onCreated: (code: string) => void;
}) {
  const [suffix, setSuffix] = useState("");
  const [name, setName] = useState("");
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const label = node.code.length === 6 ? "auxiliar" : "subcuenta del auxiliar";
  return (
    <form
      className="accounting-form"
      onSubmit={async event => {
        event.preventDefault();
        setState({ busy: true });
        try {
          const result = await apiPost<{ data: { code: string } }>("/v1/accounting/sector-accounts", {
            sector: catalog,
            parentCode: node.code,
            suffix,
            name: name.trim(),
          });
          onCreated(result.data.code);
        } catch (error) {
          setState({ busy: false, error: (error as Error).message });
        }
      }}
    >
      <h4>Crear {label}</h4>
      <div className="accounting-new">
        <label className="field">
          Código
          <span className="accounting-code">
            <b>{node.code}</b>
            <input
              aria-label="Dos dígitos del código nuevo"
              value={suffix}
              onChange={event => setSuffix(event.target.value.replace(/\D/g, "").slice(0, 2))}
              inputMode="numeric"
              pattern="(?!00)[0-9]{2}"
              required
            />
          </span>
        </label>
        <label className="field">
          Nombre
          <input value={name} onChange={event => setName(event.target.value)} minLength={3} maxLength={120} required />
        </label>
      </div>
      {state.error && (
        <p role="alert" className="collections-notice is-error">
          {state.error}
        </p>
      )}
      <button type="submit" className="primary" disabled={state.busy}>
        Crear {label}
      </button>
    </form>
  );
}

function AccountGuidance({
  node,
  path,
  catalog,
}: {
  node: ChartNode | CatalogNode;
  path: (ChartNode | CatalogNode)[];
  catalog: AccountCatalog | null;
}) {
  const guide = accountGuidance(node, path, catalog);
  return (
    <section className="accounting-guidance">
      <h3>Concepto y dinámica contable</h3>
      <dl>
        <div>
          <dt>Qué representa</dt>
          <dd>{guide.concept}</dd>
        </div>
        <div>
          <dt>Para qué sirve</dt>
          <dd>{guide.purpose}</dd>
        </div>
        <div>
          <dt>Cuándo se debita</dt>
          <dd>{guide.debit}</dd>
        </div>
        <div>
          <dt>Cuándo se acredita</dt>
          <dd>{guide.credit}</dd>
        </div>
      </dl>
      <p className="report-hint">
        {catalog === "comercial"
          ? "Guía de Betel basada en la estructura histórica del PUC de comerciantes."
          : catalog
            ? "Guía de Betel para interpretar el rubro de supervisión. El registro se realiza según el plan de la entidad."
            : "Guía de Betel para interpretar el código y su naturaleza contable."}
        {node.hasChildren && " Este nivel agrupa los códigos que dependen de él."}
      </p>
    </section>
  );
}

function AccountDetail({
  node,
  path,
  canEdit,
  onChanged,
  onDeleted,
}: {
  node: ChartNode;
  path: (ChartNode | CatalogNode)[];
  canEdit: boolean;
  onChanged: (text: string, code?: string) => void;
  onDeleted: (text: string) => void;
}) {
  const [name, setName] = useState(node.name);
  const [active, setActive] = useState(node.active);
  const [child, setChild] = useState({ suffix: "", name: "" });
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const run = async (action: () => Promise<unknown>, done: () => void) => {
    setState({ busy: true });
    try {
      await action();
      setState({ busy: false });
      done();
    } catch (error) {
      setState({ busy: false, error: (error as Error).message });
    }
  };
  const childKind = childLabel[node.level];
  const childCode = child.suffix.length === 2 ? node.code + child.suffix : null;
  return (
    <div className="accounting-card">
      <p className="eyebrow">
        {levelLabels[node.level]} · {node.source === "PUC" ? "PUC" : "de la organización"}
      </p>
      <h3>
        {node.code} · {node.name}
      </h3>
      <div className="accounting-badges">
        <span className="pay-badge">Naturaleza {node.nature === "DEBIT" ? "débito" : "crédito"}</span>
        <span className={node.active ? "pay-badge is-ok" : "pay-badge"}>{node.active ? "Activa" : "Inactiva"}</span>
        {node.system && <span className="pay-badge is-info">Usada por Betel</span>}
        {node.postable && <span className="pay-badge is-pending">De movimiento</span>}
      </div>
      <dl className="accounting-figures">
        <div>
          <dt>Saldo</dt>
          <dd>
            <b>{money(node.balance)}</b>
          </dd>
        </div>
        <div>
          <dt>Débitos</dt>
          <dd>{money(node.debits)}</dd>
        </div>
        <div>
          <dt>Créditos</dt>
          <dd>{money(node.credits)}</dd>
        </div>
        <div>
          <dt>Movimientos</dt>
          <dd>{node.movements}</dd>
        </div>
      </dl>
      <p className="report-hint">
        Saldo acumulado de la cuenta y sus subcuentas con los comprobantes contabilizados.
        {node.system &&
          " La usan los comprobantes automáticos (facturas, recibos, compras, nómina…): no se puede inactivar ni eliminar."}
      </p>
      <AccountGuidance node={node} path={path} catalog={null} />

      {node.source === "ORG" && node.id && canEdit && (
        <form
          className="accounting-form"
          onSubmit={event => {
            event.preventDefault();
            run(
              () => apiPut(`/v1/accounting/accounts/${node.id}`, { name: name.trim(), active }),
              () => onChanged(`Cuenta ${node.code} actualizada.`)
            );
          }}
        >
          <h4>Editar cuenta</h4>
          <label className="field">
            Nombre
            <input
              value={name}
              onChange={event => setName(event.target.value)}
              minLength={3}
              maxLength={120}
              required
            />
          </label>
          <label className="events-check">
            <input
              type="checkbox"
              checked={active}
              disabled={node.system}
              onChange={event => setActive(event.target.checked)}
            />
            Activa (se puede usar en comprobantes)
          </label>
          <div className="report-actions">
            <button type="submit" className="primary" disabled={state.busy}>
              Guardar
            </button>
            {!node.system && (
              <button
                type="button"
                className="secondary danger"
                disabled={state.busy || node.movements > 0 || node.hasChildren}
                title={
                  node.movements ? "Tiene movimientos: inactívala" : node.hasChildren ? "Tiene subcuentas" : undefined
                }
                onClick={() =>
                  run(
                    () => apiDelete(`/v1/accounting/accounts/${node.id}`),
                    () => onDeleted(`Cuenta ${node.code} eliminada.`)
                  )
                }
              >
                Eliminar
              </button>
            )}
          </div>
        </form>
      )}

      {childKind && canEdit && (
        <form
          className="accounting-form"
          onSubmit={event => {
            event.preventDefault();
            run(
              () =>
                apiPost("/v1/accounting/accounts", {
                  parentCode: node.code,
                  suffix: child.suffix,
                  name: child.name.trim(),
                }),
              () => onChanged(`Cuenta ${childCode} creada.`, childCode ?? undefined)
            );
          }}
        >
          <h4>
            Crear {childKind} bajo {node.code}
          </h4>
          <div className="accounting-new">
            <label className="field">
              Código
              <span className="accounting-code">
                <b>{node.code}</b>
                <input
                  value={child.suffix}
                  onChange={event => setChild({ ...child, suffix: event.target.value.replace(/\D/g, "").slice(0, 2) })}
                  placeholder="05"
                  inputMode="numeric"
                  pattern="\d{2}"
                  required
                  aria-label="Dos dígitos del código nuevo"
                />
              </span>
            </label>
            <label className="field">
              Nombre
              <input
                value={child.name}
                onChange={event => setChild({ ...child, name: event.target.value })}
                minLength={3}
                maxLength={120}
                required
              />
            </label>
          </div>
          <div className="report-actions">
            <button type="submit" className="primary" disabled={state.busy || !childCode}>
              Crear {childKind}
            </button>
          </div>
        </form>
      )}
      {node.level === "CLASS" && (
        <p className="report-hint">Las clases y grupos son fijos del PUC: despliega un grupo para crear cuentas.</p>
      )}
      {state.error && (
        <p className="report-error" role="alert">
          {state.error}
        </p>
      )}
    </div>
  );
}
