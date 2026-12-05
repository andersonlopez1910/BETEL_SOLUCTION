"use client";

import { useEffect, useRef, useState } from "react";
import { apiDelete, apiPost } from "../lib/api";
import { ActionMenu } from "./action-menu";
import { Pagination, ReportStatus, useReport, useSession } from "./billing-report-common";
import { Icon } from "./brand";
import { Modal } from "./collection-dialogs";

type Integration =
  "SALES_INVOICE" | "ELECTRONIC_INVOICE" | "POS" | "SALES_CREDIT_NOTE" | "SALES_DEBIT_NOTE" | "CONTINGENCY";
type FiscalConfiguration = {
  providerName: string;
  providerReference: string;
  environment: "TEST" | "PRODUCTION";
  resolutionNumber: string;
  prefix: string;
  rangeFrom: string;
  rangeTo: string;
  validFrom: string;
  validTo: string;
};
type Voucher = {
  id: string;
  name: string;
  code: string;
  category: string;
  active: boolean;
  integrations: Integration[];
  updatedAt: string;
  currentSequence?: string;
  nextSequence?: string;
  fiscalConfiguration?: FiscalConfiguration | null;
};
type Draft = Pick<Voucher, "name" | "code" | "category" | "active" | "integrations" | "fiscalConfiguration">;
const categories = ["Contabilidad", "Ventas", "Compras", "Tesorería", "Nómina", "Inventarios"];
const blank: Draft = { name: "", code: "", category: "", active: true, integrations: [], fiscalConfiguration: null };
const emptyFiscal: FiscalConfiguration = {
  providerName: "",
  providerReference: "",
  environment: "TEST",
  resolutionNumber: "",
  prefix: "",
  rangeFrom: "",
  rangeTo: "",
  validFrom: "",
  validTo: "",
};
const salesIntegrations: [Integration, string][] = [
  ["SALES_INVOICE", "Factura de venta"],
  ["ELECTRONIC_INVOICE", "Facturación electrónica"],
  ["SALES_CREDIT_NOTE", "Nota crédito de venta"],
  ["SALES_DEBIT_NOTE", "Nota débito de venta"],
  ["POS", "Facturación POS"],
  ["CONTINGENCY", "Contingencia"],
];

export function VoucherTypes() {
  const { canAccounting } = useSession();
  const report = useReport<{ data: Voucher[] }>("/v1/accounting/voucher-types");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("todos");
  const [category, setCategory] = useState("");
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<{
    draft: Draft;
    id?: string;
    currentSequence?: string;
    nextSequence?: string;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const [deleting, setDeleting] = useState<Voucher | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const records = report.data?.data ?? [];
  const filtered = records.filter(
    row =>
      (row.name.toLowerCase().includes(search.toLowerCase()) ||
        row.code.toLowerCase().includes(search.toLowerCase())) &&
      (status === "todos" || row.active === (status === "activos")) &&
      (!category || category === row.category)
  );
  const rows = filtered.slice((page - 1) * 10, page * 10);
  const edit = (row: Voucher) =>
    setEditor({
      id: row.id,
      currentSequence: row.currentSequence,
      nextSequence: row.nextSequence,
      draft: {
        name: row.name,
        code: row.code,
        category: row.category,
        active: row.active,
        integrations: row.integrations ?? [],
        fiscalConfiguration: row.fiscalConfiguration ?? null,
      },
    });
  return (
    <section className="panel voucher-types-screen">
      <div className="voucher-types-intro">
        <div className="voucher-types-icon" aria-hidden="true">
          <Icon name="filePlus" size={25} />
        </div>
        <div>
          <h2>Tipos de comprobantes</h2>
          <p>Configura los documentos utilizados para registrar las operaciones contables de la organización.</p>
        </div>
      </div>
      <div className="voucher-types-filters">
        <label className="field">
          <span className="sr-only">Buscar</span>
          <input
            placeholder="Buscar por código o nombre..."
            value={search}
            onChange={e => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </label>
        <label className="field">
          Estado
          <select
            value={status}
            onChange={e => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="todos">Todos</option>
            <option value="activos">Activos</option>
            <option value="inactivos">Inactivos</option>
          </select>
        </label>
        <label className="field">
          Categoría
          <select
            value={category}
            onChange={e => {
              setCategory(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Todas</option>
            {[...new Set(records.map(row => row.category))].sort().map(value => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        {canAccounting && (
          <button className="primary" type="button" onClick={() => setEditor({ draft: { ...blank } })}>
            ＋ Nuevo comprobante
          </button>
        )}
      </div>
      {notice && (
        <p className="collections-notice" role="status">
          {notice}
        </p>
      )}
      <ReportStatus loading={report.loading && !report.data} error={report.error} />
      {report.data && (
        <div className="report-table-wrap">
          <table className="report-table voucher-types-table">
            <thead>
              <tr>
                <th>Código</th>
                <th>Nombre del comprobante</th>
                <th>Categoría</th>
                <th>Consecutivo</th>
                <th>Estado</th>
                <th>Última modificación</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id}>
                  <td>
                    <span className="voucher-code">{row.code}</span>
                  </td>
                  <td>{row.name}</td>
                  <td>{row.category}</td>
                  <td>
                    <span>{row.currentSequence ?? "0"}</span>
                    <small className="voucher-next">Próximo {row.nextSequence ?? "—"}</small>
                  </td>
                  <td>
                    <span className={row.active ? "pay-badge is-ok" : "pay-badge"}>
                      {row.active ? "Activo" : "Inactivo"}
                    </span>
                  </td>
                  <td>{new Date(row.updatedAt).toLocaleString("es-CO", { timeZone: "America/Bogota" })}</td>
                  <td>
                    {canAccounting && (
                      <ActionMenu
                        label={`Acciones para ${row.name}`}
                        items={[
                          { label: "Editar", onSelect: () => edit(row) },
                          {
                            label: "Duplicar",
                            onSelect: () =>
                              setEditor({
                                draft: { ...blank, category: row.category, integrations: row.integrations ?? [] },
                              }),
                          },
                          {
                            label: "Eliminar",
                            danger: true,
                            onSelect: () => {
                              setDeleteError("");
                              setDeleting(row);
                            },
                          },
                        ]}
                      >
                        ⋮
                      </ActionMenu>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p className="report-message">No hay tipos de comprobantes para mostrar.</p>}
        </div>
      )}
      <Pagination page={page} pageSize={10} total={filtered.length} onPage={setPage} />
      {editor && (
        <VoucherDrawer
          editor={editor}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            setNotice(editor.id ? "Comprobante actualizado correctamente." : "Comprobante creado correctamente.");
            report.reload();
          }}
        />
      )}
      {deleting && (
        <Modal
          title="Eliminar tipo de comprobante"
          onClose={() => {
            if (!deleteBusy) setDeleting(null);
          }}
          closeButton={!deleteBusy}
        >
          <p>
            ¿Deseas eliminar {deleting.code} · {deleting.name}?
          </p>
          {deleteError && (
            <p className="report-error" role="alert">
              {deleteError}
            </p>
          )}
          <div className="report-actions">
            <button type="button" className="secondary" disabled={deleteBusy} onClick={() => setDeleting(null)}>
              Cancelar
            </button>
            <button
              type="button"
              className="primary"
              disabled={deleteBusy}
              onClick={async () => {
                setDeleteBusy(true);
                setDeleteError("");
                try {
                  await apiDelete(`/v1/accounting/voucher-types/${deleting.id}`);
                  setDeleting(null);
                  setNotice("Tipo de comprobante eliminado correctamente.");
                  setPage(1);
                  report.reload();
                } catch (error) {
                  setDeleteError((error as Error).message);
                } finally {
                  setDeleteBusy(false);
                }
              }}
            >
              Eliminar
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function FiscalFields({
  value,
  onChange,
}: {
  value: FiscalConfiguration;
  onChange: (value: FiscalConfiguration) => void;
}) {
  return (
    <>
      <label className="field">
        Proveedor tecnológico
        <input
          required
          maxLength={120}
          value={value.providerName}
          onChange={event => onChange({ ...value, providerName: event.target.value })}
        />
      </label>
      <label className="field">
        Referencia de configuración del proveedor
        <input
          maxLength={120}
          value={value.providerReference}
          onChange={event => onChange({ ...value, providerReference: event.target.value })}
        />
      </label>
      <label className="field">
        Ambiente
        <select
          value={value.environment}
          onChange={event =>
            onChange({ ...value, environment: event.target.value as FiscalConfiguration["environment"] })
          }
        >
          <option value="TEST">Habilitación / pruebas</option>
          <option value="PRODUCTION">Producción</option>
        </select>
      </label>
      <label className="field">
        Número de resolución
        <input
          required
          maxLength={40}
          value={value.resolutionNumber}
          onChange={event => onChange({ ...value, resolutionNumber: event.target.value })}
        />
      </label>
      <label className="field">
        Prefijo fiscal
        <input
          maxLength={10}
          pattern="[A-Za-z0-9]*"
          value={value.prefix}
          onChange={event => onChange({ ...value, prefix: event.target.value.toUpperCase() })}
        />
      </label>
      <div className="voucher-drawer-pair">
        <label className="field">
          Número inicial
          <input
            required
            inputMode="numeric"
            pattern="[1-9][0-9]*"
            value={value.rangeFrom}
            onChange={event => onChange({ ...value, rangeFrom: event.target.value })}
          />
        </label>
        <label className="field">
          Número final
          <input
            required
            inputMode="numeric"
            pattern="[1-9][0-9]*"
            value={value.rangeTo}
            onChange={event => onChange({ ...value, rangeTo: event.target.value })}
          />
        </label>
      </div>
      <div className="voucher-drawer-pair">
        <label className="field">
          Vigente desde
          <input
            required
            type="date"
            value={value.validFrom}
            onChange={event => onChange({ ...value, validFrom: event.target.value })}
          />
        </label>
        <label className="field">
          Vigente hasta
          <input
            required
            type="date"
            value={value.validTo}
            onChange={event => onChange({ ...value, validTo: event.target.value })}
          />
        </label>
      </div>
    </>
  );
}

function VoucherDrawer({
  editor,
  onClose,
  onSaved,
}: {
  editor: { draft: Draft; id?: string; currentSequence?: string; nextSequence?: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(editor.draft);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="voucher-drawer"
      onClose={onClose}
      aria-label={editor.id ? "Editar tipo de comprobante" : "Nuevo tipo de comprobante"}
    >
      <form
        onInvalidCapture={event => {
          const section = (event.target as HTMLElement).closest("details");
          if (section) section.open = true;
        }}
        onSubmit={async e => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            await apiPost(`/v1/accounting/voucher-types/${editor.id ?? "new"}`, draft);
            onSaved();
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <header>
          <button className="voucher-drawer-close" type="button" onClick={onClose} aria-label="Cerrar">
            ×
          </button>
          <span className="voucher-drawer-icon" aria-hidden="true">
            <Icon name="filePlus" size={25} />
          </span>
          <div>
            <h2>{editor.id ? "Editar tipo de comprobante" : "Nuevo tipo de comprobante"}</h2>
            <p>Define las características y comportamiento contable del documento.</p>
          </div>
        </header>
        <div className="voucher-drawer-content">
          <details className="voucher-drawer-section" open>
            <summary>
              <Icon name="document" size={19} /> Información general
            </summary>
            <div className="voucher-drawer-fields">
              <label className="field">
                <span>
                  Nombre del comprobante <span className="voucher-required">*</span>
                </span>
                <input
                  required
                  minLength={3}
                  maxLength={120}
                  placeholder="Ej. Comprobante de egreso"
                  value={draft.name}
                  onChange={e => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <div className="voucher-drawer-pair">
                <label className="field">
                  <span>
                    Código <span className="voucher-required">*</span>
                  </span>
                  <input
                    required
                    pattern="[A-Za-z0-9]{1,12}"
                    placeholder="Ej. EG1"
                    value={draft.code}
                    onChange={e => setDraft({ ...draft, code: e.target.value.toUpperCase() })}
                  />
                </label>
                <label className="field">
                  <span>
                    Categoría <span className="voucher-required">*</span>
                  </span>
                  <select
                    required
                    value={draft.category}
                    onChange={e =>
                      setDraft({
                        ...draft,
                        category: e.target.value,
                        integrations:
                          e.target.value === "Ventas"
                            ? [...new Set([...draft.integrations, "SALES_INVOICE" as const])]
                            : [],
                        fiscalConfiguration: e.target.value === "Ventas" ? draft.fiscalConfiguration : null,
                      })
                    }
                  >
                    <option value="">Seleccionar categoría</option>
                    {categories.map(value => (
                      <option key={value}>{value}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="voucher-state">
                <span>Estado</span>
                <label className="voucher-switch">
                  <input
                    type="checkbox"
                    checked={draft.active}
                    onChange={e => setDraft({ ...draft, active: e.target.checked })}
                  />
                  <span aria-hidden="true" className="voucher-switch-track" /> Activo
                </label>
              </div>
            </div>
          </details>
          <details className="voucher-drawer-section">
            <summary>
              <Icon name="document" size={19} /> Numeración
            </summary>
            <div className="voucher-drawer-fields">
              <div className="voucher-drawer-pair">
                <label className="field">
                  Consecutivo interno actual
                  <input readOnly value={editor.currentSequence ?? "Se inicia al guardar"} />
                </label>
                <label className="field">
                  Próximo consecutivo interno
                  <input readOnly value={editor.nextSequence ?? "Se asigna al guardar"} />
                </label>
              </div>
              {draft.category === "Ventas" && (
                <>
                  <label className="events-check">
                    <input
                      type="checkbox"
                      checked={!!draft.fiscalConfiguration}
                      onChange={event =>
                        setDraft({
                          ...draft,
                          fiscalConfiguration: event.target.checked ? { ...emptyFiscal } : null,
                        })
                      }
                    />{" "}
                    Registrar datos de resolución y proveedor
                  </label>
                  {draft.fiscalConfiguration && (
                    <FiscalFields
                      value={draft.fiscalConfiguration}
                      onChange={fiscalConfiguration => setDraft({ ...draft, fiscalConfiguration })}
                    />
                  )}
                  <p className="report-hint">
                    Datos preparatorios. El proveedor y la resolución aún no están conectados a la emisión.
                  </p>
                </>
              )}
            </div>
          </details>
          {draft.category === "Ventas" && (
            <details className="voucher-drawer-section">
              <summary>
                <Icon name="document" size={19} /> Integraciones
              </summary>
              <div className="voucher-drawer-fields">
                {salesIntegrations.map(([value, label]) => (
                  <label className="events-check" key={value}>
                    <input
                      type="checkbox"
                      checked={draft.integrations.includes(value)}
                      onChange={event =>
                        setDraft({
                          ...draft,
                          integrations: event.target.checked
                            ? [...draft.integrations, value]
                            : draft.integrations.filter(item => item !== value),
                        })
                      }
                    />{" "}
                    {label}
                  </label>
                ))}
                <p className="report-hint">
                  Factura de venta, facturación electrónica y POS habilitan el tipo en el formulario de factura.
                </p>
              </div>
            </details>
          )}
          {(["Comportamiento contable", "Aplicación contable", "Reglas del comprobante", "Observaciones"] as const).map(
            label => (
              <details className="voucher-drawer-section" key={label}>
                <summary>
                  <Icon name="document" size={19} /> {label}
                </summary>
                <p className="voucher-section-pending">Esta configuración está en desarrollo.</p>
              </details>
            )
          )}
          <p className="report-hint">
            El consecutivo interno se asigna al guardar la factura. La numeración fiscal se gestiona por separado.
          </p>
          {error && (
            <p className="report-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer>
          <button className="secondary" type="button" onClick={onClose}>
            Cancelar
          </button>
          <button className="primary" disabled={busy} type="submit">
            Guardar comprobante
          </button>
        </footer>
      </form>
    </dialog>
  );
}
