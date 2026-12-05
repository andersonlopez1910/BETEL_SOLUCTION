"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { apiGet, apiPost } from "../lib/api";
import { openInvoicePdf } from "../lib/invoice-pdf";
import { money } from "./billing-report-common";
import { computeLine, r2 } from "@betel/contracts/tax-engine";
import { CustomerPicker, type CustomerOption } from "./customer-picker";
import { aiuAmounts, aiuFactor, InvoiceAiuToggle, type AiuConfig } from "./invoice-aiu";
import { InvoicePrintDialog } from "./invoice-print";
import { LineDiscount } from "./line-discount";
import { useToast } from "./toast-provider";

type Product = { id: string; sku: string | null; name: string; description: string | null; kind: string; unit: string; unitPrice: string; taxRate: string; taxTreatment: "TAXED" | "EXEMPT" | "EXCLUDED" | "OTHER"; taxConfig: { appliesInc: boolean; incRate: string | null } | null; priceEntered?: string; priceIncludesTaxes?: boolean; saleTaxTreatment?: string; billingChannel?: string };
type InvoiceVoucher = { id: string; code: string; name: string; nextSequence: string; documentType: "FE" | "POS" };
type Line = { productId: string; description: string; quantity: string; unitPrice: string; discountEnabled: boolean; discountType: "PERCENTAGE" | "FIXED"; discountValue: string; taxRate: number; taxTreatment: Product["taxTreatment"]; incRate: number; unit: string; includesTax: boolean; code: string };

const blank = (): Line => ({ productId: "", description: "", quantity: "1", unitPrice: "", discountEnabled: false, discountType: "PERCENTAGE", discountValue: "0", taxRate: 19, taxTreatment: "TAXED", incRate: 0, unit: "—", includesTax: false, code: "" });
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());

/** Compositor de factura: el cálculo mostrado es orientativo; el API recalcula y persiste los importes. */
export function ElectronicInvoiceForm() {
  const toast = useToast();
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerOption | null>(null);
  const customerId = selectedCustomer?.id ?? "";
  const [aiu, setAiu] = useState<AiuConfig | null>(null);
  // FE = factura electrónica; POS = documento equivalente electrónico POS (mismo motor tributario).
  const [documentType, setDocumentType] = useState<"FE" | "POS">("FE");
  const [voucherTypes, setVoucherTypes] = useState<InvoiceVoucher[]>([]);
  const [voucherTypeId, setVoucherTypeId] = useState("");
  const [voucherError, setVoucherError] = useState("");
  const [voucherNumber, setVoucherNumber] = useState("");
  const selectedVoucher = voucherTypes.find(item => item.id === voucherTypeId);
  const [orderReference, setOrderReference] = useState("");
  // Cliente genérico de las ventas POS (CC 222222222222); la API lo crea la primera vez.
  const useFinalConsumer = async () => {
    try {
      const response = await apiPost<{ data: CustomerOption }>("/v1/parties/final-consumer");
      setSelectedCustomer(response.data);
    } catch (reason) {
      setError((reason as Error).message);
    }
  };
  const allowed = (product: Product) =>
    product.billingChannel === "NO_FACTURABLE" ? false : !product.billingChannel || product.billingChannel === "AMBOS" || product.billingChannel === documentType;
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [paymentMethod, setPaymentMethod] = useState<"CASH" | "CREDIT">("CASH");
  const [paymentMethodCode, setPaymentMethodCode] = useState("42");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [internalNotes, setInternalNotes] = useState("");
  const [invoiceId, setInvoiceId] = useState<string | null>(null);
  const [status, setStatus] = useState("BORRADOR");
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const busy = saving || sending;
  const savedInvoiceId = useRef<string | null>(null);
  const creationRequestId = useRef<string | null>(null);
  const savingRequest = useRef<Promise<string | null> | null>(null);
  const sendingRequest = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedNumber, setIssuedNumber] = useState<string | null>(null);
  // Después de la venta se elige cómo imprimir: tirilla POS o factura electrónica en carta.
  const [printOpen, setPrintOpen] = useState(false);

  useEffect(() => { apiGet<{ data: Product[] }>("/v1/invoice-catalog/products").then(result => setProducts(result.data), () => setProducts([])); }, []);
  useEffect(() => {
    if (invoiceId) return;
    let cancelled = false;
    const load = () => {
      apiGet<{ data: InvoiceVoucher[] }>("/v1/invoice-catalog/voucher-types").then(result => {
        if (cancelled) return;
        setVoucherError("");
        setVoucherTypes(result.data);
        setVoucherTypeId(current => {
          if (result.data.some(item => item.id === current)) return current;
          return result.data.length === 1 ? result.data[0]!.id : "";
        });
      }, reason => { if (!cancelled) setVoucherError((reason as Error).message); });
    };
    load();
    window.addEventListener("focus", load);
    return () => { cancelled = true; window.removeEventListener("focus", load); };
  }, [invoiceId]);
  useEffect(() => {
    if (!invoiceId && selectedVoucher) setDocumentType(selectedVoucher.documentType);
  }, [invoiceId, selectedVoucher]);

  // Motor tributario único (@betel/contracts): el mismo cálculo que hace la API al guardar. Con precio con
  // impuestos incluidos los discrimina; no los vuelve a sumar.
  const computed = useMemo(() => lines.map(line => {
    const vatRate = line.taxTreatment === "TAXED" ? line.taxRate : 0;
    const result = computeLine({ quantity: Number(line.quantity || 0), unitPrice: Number(line.unitPrice || 0), includesTax: line.includesTax, vatRate, incRate: line.incRate, discountType: line.discountType, discountValue: line.discountEnabled ? Math.min(Number(line.discountValue || 0), line.discountType === "PERCENTAGE" ? 100 : Infinity) : 0 });
    // Con AIU el IVA va sobre la base elegida: subtotal, base AIU (A + I + U) o utilidad.
    const vat = aiu ? r2(result.base * aiuFactor(aiu, aiu.vatBase) * vatRate / 100) : result.vat;
    const total = aiu ? r2(result.base + vat + result.inc) : result.total;
    return { gross: result.grossBase, discount: result.discountBase, base: result.base, vatRate, vat, incRate: line.incRate, inc: result.inc, total };
  }), [lines, aiu]);
  const totals = computed.reduce((total, line) => ({ gross: total.gross + line.gross, discount: total.discount + line.discount, base: total.base + line.base, vat: total.vat + line.vat, inc: total.inc + line.inc, total: total.total + line.total }), { gross: 0, discount: 0, base: 0, vat: 0, inc: 0, total: 0 });
  const aiuValues = aiuAmounts(aiu, totals.base);
  // Modelo 2: la base AIU se suma al total; modelo 1: ya está dentro de los precios.
  const invoiceTotal = totals.total + (aiuValues?.added ? aiuValues.total : 0);
  const change = (index: number, patch: Partial<Line>) => setLines(current => current.map((line, i) => i === index ? { ...line, ...patch } : line));
  const chooseProduct = (index: number, id: string) => {
    const product = products.find(item => item.id === id);
    if (!product) return change(index, { productId: id });
    // Parametrización del producto: precio tal como se configuró (con o sin impuestos), tratamiento y tarifas.
    const includesTax = product.priceIncludesTaxes ?? false;
    change(index, { productId: id, description: product.description || product.name, unitPrice: String(Number(includesTax ? (product.priceEntered ?? product.unitPrice) : product.unitPrice)), includesTax, taxRate: Number(product.taxRate), taxTreatment: product.taxTreatment, incRate: product.taxConfig?.appliesInc ? Number(product.taxConfig.incRate || 0) : 0, unit: product.unit, code: product.sku ?? "" });
  };
  const body = () => ({ customerId, issueDate: today, dueDate: paymentMethod === "CREDIT" ? dueDate : undefined, paymentMethod, paymentMethodCode: paymentMethod === "CASH" ? paymentMethodCode : undefined, currency: "COP", notes: notes || undefined, internalNotes: internalNotes || undefined, lines: lines.map(line => ({ productId: line.productId || undefined, description: line.description, quantity: Number(line.quantity), unitPrice: Number(line.unitPrice), discountType: line.discountType, discountValue: line.discountEnabled ? Number(line.discountValue || 0) : 0, taxRate: line.taxRate, taxTreatment: line.taxTreatment, incRate: line.incRate, priceIncludesTax: line.includesTax })), aiu: aiu ?? undefined, documentType, voucherTypeId, creationRequestId: creationRequestId.current, orderReference: documentType === "POS" && orderReference.trim() ? orderReference.trim() : undefined });
  const save = async () => {
    if (savedInvoiceId.current) return savedInvoiceId.current;
    if (savingRequest.current) return savingRequest.current;
    if (!voucherTypeId) { setError("Selecciona un tipo de comprobante habilitado para facturación."); return null; }
    creationRequestId.current ??= crypto.randomUUID();
    setSaving(true); setError(null);
    const request = (async () => {
      try {
        const response = await apiPost<{ data: { id: string; voucherSnapshot?: { code: string; number: string } } }>("/v1/invoices", body());
        savedInvoiceId.current = response.data.id;
        setInvoiceId(response.data.id);
        if (response.data.voucherSnapshot) setVoucherNumber(`${response.data.voucherSnapshot.code}-${response.data.voucherSnapshot.number}`);
        setStatus("LISTA PARA ENVIAR");
        return response.data.id;
      } catch (reason) {
        setError((reason as Error).message);
        return null;
      }
    })();
    savingRequest.current = request;
    try { return await request; }
    finally { savingRequest.current = null; setSaving(false); }
  };
  const send = async () => {
    if (sendingRequest.current) return;
    sendingRequest.current = true;
    setSending(true); setError(null);
    try {
      const id = savedInvoiceId.current ?? await save(); if (!id) return;
      const response = await apiPost<{
        data: { dianStatus: string; prefix: string | null; number: string | null };
        inventoryWarnings?: { name: string; missing: number }[];
      }>(`/v1/invoices/${id}/issue`);
      const number = `${response.data.prefix ?? ""}${response.data.number ?? ""}`;
      setIssuedNumber(number || "Factura emitida");
      setPrintOpen(true);
      setStatus(response.data.dianStatus === "ACCEPTED" ? "ACEPTADA DIAN" : "EN VALIDACIÓN");
      toast.success({ title: "Factura enviada correctamente", description: `${number || "La factura"} fue procesada correctamente.` });
      if (response.inventoryWarnings?.length)
        toast.warning({
          title: "Factura con inventario negativo",
          description: response.inventoryWarnings.map(item => `${item.name}: faltan ${item.missing}`).join(", "),
        });
    }
    catch (reason) { setError((reason as Error).message); }
    finally { sendingRequest.current = false; setSending(false); }
  };

  return <form className="electronic-invoice" onSubmit={event => { event.preventDefault(); void save(); }}>
    <header className="invoice-composer-head"><div><span className="eyebrow">FACTURACIÓN ELECTRÓNICA</span><h2>Nueva factura electrónica</h2><p>Crea, valida y envía una factura electrónica de venta a la DIAN.</p></div><b className={`invoice-status ${status === "BORRADOR" ? "" : "is-ready"}`}>{status}</b></header>
    <div className="invoice-workspace"><main>
      <section className="invoice-card invoice-document-data"><h3>Documento</h3><div className="invoice-fields"><label>Tipo de comprobante<select value={voucherTypeId} disabled={!!invoiceId} required onChange={event => { const selected = voucherTypes.find(item => item.id === event.target.value); setVoucherTypeId(event.target.value); if (selected) setDocumentType(selected.documentType); }}><option value="">Selecciona un comprobante</option>{voucherTypes.map(item => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label><label>Número de factura interno<input value={voucherNumber || (selectedVoucher ? `${selectedVoucher.code}-${selectedVoucher.nextSequence}` : "Selecciona un comprobante")} readOnly /></label><label>Fecha<input value={today} readOnly /></label><label>Moneda<select defaultValue="COP"><option value="COP">COP · Peso colombiano</option></select></label></div>{selectedVoucher && !invoiceId && <p className="report-hint">Próximo consecutivo estimado. El número definitivo se asigna al guardar.</p>}{voucherError && <p className="report-error" role="alert">{voucherError}</p>}{!voucherError && !voucherTypes.length && <p className="report-hint">Configura un tipo de comprobante activo para facturación en Contabilidad → Tipos de comprobantes.</p>}<InvoiceAiuToggle value={aiu} onChange={setAiu} /></section>
      <section className="invoice-card"><div className="section-title"><h3>Cliente</h3><span>{selectedCustomer ? "Datos fiscales cargados" : "Obligatorio"}</span></div><CustomerPicker value={selectedCustomer} onChange={setSelectedCustomer} />{documentType === "POS" && <div className="pos-extras"><button type="button" className="secondary" onClick={() => void useFinalConsumer()}>Consumidor final</button><label>Pedido<input value={orderReference} onChange={event => setOrderReference(event.target.value)} maxLength={60} placeholder="Ej.: Mostrador #1839" /></label></div>}{selectedCustomer && <div className="customer-snapshot"><b>{selectedCustomer.legalName}</b><span>{selectedCustomer.identificationNumber} · {selectedCustomer.email || "Sin correo"}</span><span>{selectedCustomer.address || "Dirección no registrada"}</span></div>}</section>
      <section className="invoice-card invoice-lines"><div className="section-title"><h3>Productos y servicios</h3><span>Los impuestos se cargan desde el maestro</span></div><div className="invoice-line-head"><span>#</span><span>Producto / servicio</span><span>Descripción</span><span>Cant.</span><span>Unidad</span><span>Precio unit.</span><span>Desc.</span><span>Base</span><span>Impuestos</span><span>Total</span><span /></div>{lines.map((line, index) => <div className="invoice-line" key={index}><span>{index + 1}</span><select value={line.productId} onChange={event => chooseProduct(index, event.target.value)}><option value="">Selecciona…</option>{products.filter(product => allowed(product) || product.id === line.productId).map(product => <option key={product.id} value={product.id}>{product.sku ? `${product.sku} · ` : ""}{product.name}</option>)}</select><textarea value={line.description} onChange={event => change(index, { description: event.target.value })} rows={1} /><input type="number" min="0.0001" step="0.0001" value={line.quantity} onChange={event => change(index, { quantity: event.target.value })} /><span>{line.unit}</span><span className="line-price"><input type="number" min="0" step="0.01" value={line.unitPrice} onChange={event => change(index, { unitPrice: event.target.value })} /><label className="line-includes-tax" title="Marcado: el precio ya contiene los impuestos y Betel los discrimina sin volver a sumarlos."><input type="checkbox" checked={line.includesTax} onChange={event => change(index, { includesTax: event.target.checked })} /> Imp. incluido</label></span><LineDiscount enabled={line.discountEnabled} type={line.discountType} value={line.discountValue} onChange={patch => change(index, patch)} /><span className="line-money">{money(computed[index]!.base)}</span><span className="line-taxes">{line.taxTreatment === "TAXED" ? <span>IVA {line.taxRate}% <b>{money(computed[index]!.vat)}</b></span> : <span>{line.taxTreatment === "EXEMPT" ? "Exento" : line.taxTreatment === "EXCLUDED" ? "Excluido" : "No gravado"}</span>}{line.incRate ? <span>INC {line.incRate}% <b>{money(computed[index]!.inc)}</b></span> : null}</span><b>{money(computed[index]!.total)}</b><button type="button" className="line-delete" disabled={lines.length === 1} onClick={() => setLines(current => current.filter((_, i) => i !== index))} aria-label="Eliminar línea">⌫</button></div>)}<button type="button" className="add-invoice-line" onClick={() => setLines(current => [...current, blank()])}>＋ Agregar producto o servicio</button></section>
      <section className="invoice-card payment-section"><h3>Forma de pago</h3><div className="payment-switch"><label><input type="radio" checked={paymentMethod === "CASH"} onChange={() => setPaymentMethod("CASH")} /> Contado</label><label><input type="radio" checked={paymentMethod === "CREDIT"} onChange={() => setPaymentMethod("CREDIT")} /> Crédito</label></div>{paymentMethod === "CASH" ? <label>Medio de pago<select value={paymentMethodCode} onChange={event => setPaymentMethodCode(event.target.value)}><option value="10">Efectivo</option><option value="42">Transferencia</option><option value="48">Tarjeta</option><option value="20">Cheque</option></select></label> : <label>Fecha de vencimiento<input type="date" min={today} value={dueDate} onChange={event => setDueDate(event.target.value)} required /></label>}<label>Observaciones<textarea value={notes} onChange={event => setNotes(event.target.value)} placeholder="Visible para el cliente" /></label><label>Notas internas<textarea value={internalNotes} onChange={event => setInternalNotes(event.target.value)} placeholder="No se transmiten a DIAN" /></label></section>
    </main><aside className="invoice-summary"><h3>Resumen</h3><p><span>Subtotal bruto</span><b>{money(totals.gross)}</b></p><p><span>Descuentos</span><b>−{money(totals.discount)}</b></p><p><span>Base gravable</span><b>{money(totals.base)}</b></p>{aiu && aiuValues && <div className="invoice-aiu-rows"><p><span>Administración {aiu.administrationRate}%</span><b>{money(aiuValues.administration)}</b></p><p><span>Imprevistos {aiu.contingencyRate}%</span><b>{money(aiuValues.contingency)}</b></p><p><span>Utilidad {aiu.profitRate}%</span><b>{money(aiuValues.profit)}</b></p><p><span>Base AIU {aiuValues.added ? "(sumada)" : "(no sumada)"}</span><b>{money(aiuValues.total)}</b></p></div>}<p><span>IVA</span><b>{money(totals.vat)}</b></p><p><span>INC</span><b>{money(totals.inc)}</b></p><div className="invoice-total"><span>TOTAL FACTURA</span><b>{money(invoiceTotal)}</b></div><p><span>Retenciones</span><b>−{money(0)}</b></p><div className="invoice-net"><span>NETO ESTIMADO A RECIBIR</span><b>{money(invoiceTotal)}</b></div><details><summary>Configuración DIAN</summary><p>La validación y transmisión se ejecutan en el servidor. Ambiente: habilitación/sandbox según la configuración de la empresa.</p></details></aside></div>
    {error && <p className="invoice-error" role="alert">{error}</p>}
    {issuedNumber && invoiceId && <section className="invoice-issued-actions"><b>{issuedNumber}</b><span>Factura procesada. Puedes consultar su representación gráfica sin salir de esta pantalla.</span><button type="button" className="primary" onClick={() => setPrintOpen(true)}>🖨 Imprimir</button><button type="button" className="secondary" onClick={() => void openInvoicePdf(invoiceId).catch(reason => setError((reason as Error).message))}>↗ Ver factura</button><button type="button" className="secondary" onClick={() => location.reload()}>Nueva factura</button><a className="secondary" href="/reportes/facturacion?tab=ventas">Ir al reporte de facturación</a></section>}
    {printOpen && invoiceId && <InvoicePrintDialog invoiceId={invoiceId} preferred={documentType === "POS" ? "POS" : "LETTER"} onClose={() => setPrintOpen(false)} />}
    <footer className="invoice-actions"><button type="button" className="secondary" onClick={() => history.back()}>Cancelar</button><button type="submit" className="secondary" disabled={busy || Boolean(invoiceId)}>{saving ? "Guardando…" : invoiceId ? "Borrador guardado" : "Guardar borrador"}</button><button type="button" className="primary" onClick={() => void send()} disabled={busy || Boolean(issuedNumber)}>{sending ? "Enviando…" : "✈ Guardar y enviar"}</button></footer>
  </form>;
}
