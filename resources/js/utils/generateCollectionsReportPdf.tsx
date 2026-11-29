// utils/generateCollectionsReportPdf.ts

import jsPDF from 'jspdf';
import autoTable, { CellHookData, RowInput } from 'jspdf-autotable';

// ============================================
// TYPES (matches backend response shape)
// ============================================

export interface CollectionTransaction {
    date: string; // YYYY-MM-DD
    visit_token: string;
    patient: string;
    invoice: string;
    service: string;
    department: string;
    amount: number;
    /** Cash, Card, Mobile Money, Bank Transfer, Insurance */
    payment_method: string;
    policy_number: string;
    authorization_code: string;
}

export interface CashSection {
    count: number;
    total: number;
    transactions: CollectionTransaction[];
}

export interface InsuranceProviderGroup {
    provider: string;
    count: number;
    total: number;
    transactions: CollectionTransaction[];
}

export interface CollectionsReportJson {
    meta: {
        hospital?: string;
        title: string;
        department: string;
        all_departments: boolean;
        from: string; // YYYY-MM-DD
        to: string; // YYYY-MM-DD
        mode?: string;
        generated_at: string;
        generated_by: string;
    };
    summary: {
        total_transactions: number;
        total_amount: number;
        cash_count: number;
        cash_total: number;
        insurance_count: number;
        insurance_total: number;
    };
    cash: CashSection;
    insurance: { providers: InsuranceProviderGroup[] };
}

interface EnrichedTransaction extends CollectionTransaction {
    paymentChannel: 'Cash' | 'Insurance';
    /** Insurer name for insurance rows; payment method name for cash rows */
    providerName: string;
}

interface InvoiceSubGroup {
    key: string;
    date: string;
    visit_token: string;
    invoice: string;
    paymentLabel: string;
    /** Second line under the payment label (policy no. / authorization code) */
    paymentDetail: string;
    items: EnrichedTransaction[];
    subtotal: number;
}

interface PatientGroup {
    patient: string;
    totalPaid: number;
    transactionCount: number;
    invoices: InvoiceSubGroup[];
}

interface ProviderSection {
    provider: string;
    count: number;
    total: number;
    groups: PatientGroup[];
}

type RowKind = 'patient-header' | 'line-item' | 'invoice-subtotal';

interface RowMeta {
    kind: RowKind;
    /** true when this row is the last row of an invoice block */
    blockEnd: boolean;
}

// ============================================
// ACCOUNTING LEDGER PALETTE (MONOCHROME INK)
// ============================================

type RGB = [number, number, number];

const PALETTE = {
    ink: [15, 23, 42] as RGB, // Slate 900 - Primary ink & headers
    charcoal: [51, 65, 85] as RGB, // Slate 700 - Secondary text
    muted: [100, 116, 139] as RGB, // Slate 500 - Metadata & labels
    rule: [148, 163, 184] as RGB, // Slate 400 - Solid accounting rules
    dotRule: [203, 213, 225] as RGB, // Slate 300 - Dotted row dividers
    tint: [248, 250, 252] as RGB, // Slate 50  - Subtle subtotal tint
    band: [241, 245, 249] as RGB, // Slate 100 - Patient group band
    white: [255, 255, 255] as RGB,
};

const MARGIN = 14;
const UNSPECIFIED_PROVIDER = 'Unspecified Provider';
const WALK_IN = 'Walk-in / Unregistered Patient';

// ============================================
// FORMATTING & DATA HELPERS
// ============================================

const money = (n: number): string =>
    `ZMW ${Number(n || 0).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;

const pct = (part: number, total: number): string => {
    if (!total || total <= 0) return '0.0%';
    return `${((part / total) * 100).toFixed(1)}%`;
};

const plural = (n: number) => (n === 1 ? 'transaction' : 'transactions');
const pluralInvoice = (n: number) => (n === 1 ? 'invoice' : 'invoices');
const pluralPatient = (n: number) => (n === 1 ? 'patient' : 'patients');

const normKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

const formatDate = (s: string): string => {
    if (!s) return '—';
    const d = /^\d{4}-\d{2}-\d{2}/.test(s)
        ? new Date(
              Number(s.slice(0, 4)),
              Number(s.slice(5, 7)) - 1,
              Number(s.slice(8, 10)),
          )
        : new Date(s);
    if (Number.isNaN(d.getTime())) return s;
    return d.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    });
};

/** "cash" / "insurance" are payment-method labels, not insurers. */
const cleanProviderName = (name: unknown): string => {
    const s = String(name ?? '').trim();
    if (!s || /^(cash|insurance)$/i.test(s)) return UNSPECIFIED_PROVIDER;
    return s;
};

const toTransactions = (list: any): CollectionTransaction[] =>
    (Array.isArray(list) ? list : []).map((t: any) => ({
        date: String(t?.date ?? ''),
        visit_token: String(t?.visit_token ?? ''),
        patient: String(t?.patient ?? '').trim() || WALK_IN,
        invoice: String(t?.invoice ?? ''),
        service: String(t?.service ?? ''),
        department: String(t?.department ?? ''),
        amount: Number(t?.amount ?? 0),
        payment_method: String(t?.payment_method ?? '').trim(),
        policy_number: String(t?.policy_number ?? '').trim(),
        authorization_code: String(t?.authorization_code ?? '').trim(),
    }));

const sumAmount = (list: CollectionTransaction[]) =>
    list.reduce((s, t) => s + t.amount, 0);

const normalize = (raw: any): CollectionsReportJson => {
    const meta = raw?.meta ?? {};
    const cashRaw = raw?.cash ?? {};

    // Cash: new shape = cash.transactions, old shape = cash.methods[].transactions
    const cashList = Array.isArray(cashRaw.transactions)
        ? cashRaw.transactions
        : Array.isArray(cashRaw.methods)
          ? cashRaw.methods.flatMap((m: any) =>
                Array.isArray(m?.transactions) ? m.transactions : [],
            )
          : [];
    const cashTx = toTransactions(cashList);

    // Insurance providers; groups with the same cleaned name are merged
    const rawProviders: any[] = Array.isArray(raw?.insurance?.providers)
        ? raw.insurance.providers
        : [];

    const providerMap = new Map<string, CollectionTransaction[]>();
    rawProviders.forEach((p: any) => {
        const name = cleanProviderName(p?.provider);
        const tx = toTransactions(p?.transactions);
        providerMap.set(name, [...(providerMap.get(name) ?? []), ...tx]);
    });

    const providers: InsuranceProviderGroup[] = Array.from(
        providerMap.entries(),
    ).map(([provider, transactions]) => ({
        provider,
        count: transactions.length,
        total: sumAmount(transactions),
        transactions,
    }));

    const cashTotal = Number(cashRaw.total ?? sumAmount(cashTx));
    const insuranceCount = providers.reduce((s, p) => s + p.count, 0);
    const insuranceTotal = providers.reduce((s, p) => s + p.total, 0);

    return {
        meta: {
            hospital: meta.hospital || 'Hospital Billing & Revenue Department',
            title: meta.title || 'Patient Collections Statement',
            department: meta.department || 'All Departments',
            all_departments: Boolean(meta.all_departments),
            from: meta.from || '',
            to: meta.to || '',
            mode: meta.mode,
            generated_at:
                meta.generated_at || new Date().toLocaleString('en-GB'),
            generated_by: meta.generated_by || 'System',
        },
        summary: {
            total_transactions: cashTx.length + insuranceCount,
            total_amount: cashTotal + insuranceTotal,
            cash_count: cashTx.length,
            cash_total: cashTotal,
            insurance_count: insuranceCount,
            insurance_total: insuranceTotal,
        },
        cash: { count: cashTx.length, total: cashTotal, transactions: cashTx },
        insurance: { providers },
    };
};

/**
 * Patient -> Invoice -> Services, for ONE channel only (all cash, or one insurer).
 * Patient names are matched ignoring case and extra spaces, so
 * "Bussol yannik" and "Bussol Yannik" land in the same group.
 */
const buildPatientGroups = (txs: EnrichedTransaction[]): PatientGroup[] => {
    const patientMap = new Map<
        string,
        { name: string; list: EnrichedTransaction[] }
    >();

    txs.forEach((tx) => {
        const key = normKey(tx.patient);
        const entry = patientMap.get(key);
        if (entry) entry.list.push(tx);
        else patientMap.set(key, { name: tx.patient, list: [tx] });
    });

    const groups: PatientGroup[] = [];

    patientMap.forEach(({ name, list }) => {
        let totalPaid = 0;
        const invMap = new Map<string, InvoiceSubGroup>();

        list.forEach((tx) => {
            totalPaid += tx.amount;

            const invKey = `${tx.date}|${tx.visit_token}|${tx.invoice}|${tx.paymentChannel}|${tx.providerName}`;
            let inv = invMap.get(invKey);
            if (!inv) {
                const isCash = tx.paymentChannel === 'Cash';

                const details: string[] = [];
                if (!isCash) {
                    if (tx.policy_number)
                        details.push(`Policy: ${tx.policy_number}`);
                    if (tx.authorization_code)
                        details.push(`Auth: ${tx.authorization_code}`);
                }

                inv = {
                    key: invKey,
                    date: tx.date,
                    visit_token: tx.visit_token,
                    invoice: tx.invoice,
                    paymentLabel: isCash
                        ? tx.providerName
                        : `Insurance (${tx.providerName})`,
                    paymentDetail: details.join('  ·  '),
                    items: [],
                    subtotal: 0,
                };
                invMap.set(invKey, inv);
            }
            inv.items.push(tx);
            inv.subtotal += tx.amount;
        });

        const invoices = Array.from(invMap.values()).sort(
            (a, b) =>
                a.date.localeCompare(b.date) ||
                a.invoice.localeCompare(b.invoice),
        );

        groups.push({
            patient: name,
            totalPaid,
            transactionCount: list.length,
            invoices,
        });
    });

    return groups.sort((a, b) =>
        a.patient.localeCompare(b.patient, undefined, { sensitivity: 'base' }),
    );
};

const countInvoices = (groups: PatientGroup[]) =>
    groups.reduce((s, g) => s + g.invoices.length, 0);

// ============================================
// DRAWING HELPERS (DOTTED & ACCOUNTING RULES)
// ============================================

const lastY = (doc: jsPDF): number =>
    (doc as any).lastAutoTable?.finalY ?? MARGIN;

/** Start a new page when fewer than `needed` mm remain. Returns the y to draw at. */
const ensureSpace = (doc: jsPDF, y: number, needed: number): number => {
    const pageHeight = doc.internal.pageSize.getHeight();
    if (y + needed > pageHeight - 18) {
        doc.addPage();
        return MARGIN + 4;
    }
    return y;
};

/** Crisp dotted horizontal line (row dividers) */
const drawDottedRule = (
    doc: jsPDF,
    x: number,
    y: number,
    width: number,
    color: RGB = PALETTE.dotRule,
) => {
    doc.setDrawColor(...color);
    doc.setLineWidth(0.2);
    doc.setLineDashPattern([0.6, 0.9], 0);
    doc.line(x, y, x + width, y);
    doc.setLineDashPattern([], 0);
};

/** Solid horizontal line (invoice ends, totals, headers) */
const drawSolidRule = (
    doc: jsPDF,
    x: number,
    y: number,
    width: number,
    lineWidth = 0.25,
    color: RGB = PALETTE.rule,
) => {
    doc.setDrawColor(...color);
    doc.setLineWidth(lineWidth);
    doc.setLineDashPattern([], 0);
    doc.line(x, y, x + width, y);
};

// ============================================
// DRAWING BLOCKS
// ============================================

const drawLetterhead = (
    doc: jsPDF,
    meta: CollectionsReportJson['meta'],
    logo?: string,
): number => {
    const pageWidth = doc.internal.pageSize.getWidth();
    const right = pageWidth - MARGIN;
    let textX = MARGIN;

    if (logo) {
        try {
            doc.addImage(logo, 'PNG', MARGIN, 9, 18, 18);
            textX = MARGIN + 23;
        } catch {
            // ignore a bad logo and continue without it
        }
    }

    // Left: hospital, report title, department
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(...PALETTE.ink);
    doc.text(meta.hospital || '', textX, 16);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    doc.setTextColor(...PALETTE.charcoal);
    doc.text(meta.title, textX, 22.5);

    doc.setFontSize(8.5);
    doc.setTextColor(...PALETTE.muted);
    doc.text(`Department: ${meta.department}`, textX, 28);

    // Right: period + generation details
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...PALETTE.muted);
    doc.text('REPORTING PERIOD', right, 11.5, { align: 'right' });

    doc.setFontSize(10);
    doc.setTextColor(...PALETTE.ink);
    doc.text(`${formatDate(meta.from)}  –  ${formatDate(meta.to)}`, right, 17, {
        align: 'right',
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...PALETTE.muted);
    doc.text(`Generated: ${meta.generated_at}`, right, 23, { align: 'right' });
    doc.text(`By: ${meta.generated_by}`, right, 27.5, { align: 'right' });

    // Accounting-style double rule
    drawSolidRule(doc, MARGIN, 33, pageWidth - MARGIN * 2, 0.7, PALETTE.ink);
    drawSolidRule(doc, MARGIN, 34.4, pageWidth - MARGIN * 2, 0.2, PALETTE.ink);

    return 42;
};

/** Ledger-style summary strip: four figures between two rules. */
const drawSummaryStrip = (
    doc: jsPDF,
    summary: CollectionsReportJson['summary'],
    patientsServed: number,
    invoiceCount: number,
    y: number,
): number => {
    const pageWidth = doc.internal.pageSize.getWidth();
    const usable = pageWidth - MARGIN * 2;
    const colW = usable / 4;
    const h = 20;

    const stats = [
        {
            label: 'TOTAL COLLECTED',
            value: money(summary.total_amount),
            sub: `${summary.total_transactions} ${plural(summary.total_transactions)}`,
        },
        {
            label: 'CASH',
            value: money(summary.cash_total),
            sub: `${pct(summary.cash_total, summary.total_amount)} of total  ·  ${summary.cash_count} ${plural(summary.cash_count)}`,
        },
        {
            label: 'INSURANCE',
            value: money(summary.insurance_total),
            sub: `${pct(summary.insurance_total, summary.total_amount)} of total  ·  ${summary.insurance_count} ${plural(summary.insurance_count)}`,
        },
        {
            label: 'PATIENTS SERVED',
            value: String(patientsServed),
            sub: `${invoiceCount} ${pluralInvoice(invoiceCount)}`,
        },
    ];

    drawSolidRule(doc, MARGIN, y, usable, 0.25, PALETTE.rule);

    stats.forEach((s, i) => {
        const x = MARGIN + i * colW + (i === 0 ? 0 : 5);

        if (i > 0) {
            // dotted vertical divider
            doc.setDrawColor(...PALETTE.dotRule);
            doc.setLineWidth(0.2);
            doc.setLineDashPattern([0.6, 0.9], 0);
            doc.line(MARGIN + i * colW, y + 3, MARGIN + i * colW, y + h - 3);
            doc.setLineDashPattern([], 0);
        }

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7);
        doc.setTextColor(...PALETTE.muted);
        doc.text(s.label, x, y + 6);

        doc.setFontSize(13);
        doc.setTextColor(...PALETTE.ink);
        doc.text(s.value, x, y + 12.5);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(...PALETTE.muted);
        doc.text(s.sub, x, y + 17);
    });

    drawSolidRule(doc, MARGIN, y + h, usable, 0.25, PALETTE.rule);

    return y + h + 9;
};

const drawSectionTitle = (
    doc: jsPDF,
    y: number,
    title: string,
    right?: string,
): number => {
    const pageWidth = doc.internal.pageSize.getWidth();
    y = ensureSpace(doc, y, 30);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...PALETTE.ink);
    doc.text(title, MARGIN, y + 3);

    if (right) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(...PALETTE.muted);
        doc.text(right, pageWidth - MARGIN, y + 3, { align: 'right' });
    }

    drawSolidRule(
        doc,
        MARGIN,
        y + 5.5,
        pageWidth - MARGIN * 2,
        0.4,
        PALETTE.ink,
    );
    return y + 10;
};

/** Smaller heading for one insurer inside the insurance section. */
const drawProviderTitle = (
    doc: jsPDF,
    y: number,
    provider: string,
    right: string,
): number => {
    const pageWidth = doc.internal.pageSize.getWidth();
    const usable = pageWidth - MARGIN * 2;
    y = ensureSpace(doc, y, 34);

    doc.setFillColor(...PALETTE.tint);
    doc.rect(MARGIN, y, usable, 7, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...PALETTE.ink);
    doc.text(provider, MARGIN + 2, y + 4.8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...PALETTE.charcoal);
    doc.text(right, pageWidth - MARGIN - 2, y + 4.8, { align: 'right' });

    drawSolidRule(doc, MARGIN, y + 7, usable, 0.3, PALETTE.rule);
    return y + 11;
};

/** Closing total line for a section (cash / insurance / one insurer). */
const drawSectionTotal = (
    doc: jsPDF,
    y: number,
    label: string,
    count: number,
    total: number,
): number => {
    const pageWidth = doc.internal.pageSize.getWidth();
    const usable = pageWidth - MARGIN * 2;
    y = ensureSpace(doc, y, 14);

    doc.setFillColor(...PALETTE.tint);
    doc.rect(MARGIN, y, usable, 8, 'F');
    drawSolidRule(doc, MARGIN, y, usable, 0.5, PALETTE.ink);
    drawSolidRule(doc, MARGIN, y + 8, usable, 0.5, PALETTE.ink);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...PALETTE.ink);
    doc.text(label, MARGIN + 2, y + 5.4);

    doc.text(money(total), pageWidth - MARGIN - 2, y + 5.4, {
        align: 'right',
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...PALETTE.charcoal);
    doc.text(`${count} ${plural(count)}`, pageWidth - MARGIN - 62, y + 5.4, {
        align: 'right',
    });

    return y + 16;
};

const drawEmptyNote = (doc: jsPDF, y: number, text: string): number => {
    y = ensureSpace(doc, y, 12);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(...PALETTE.muted);
    doc.text(text, MARGIN + 2, y + 4);
    return y + 12;
};

/**
 * One patient = one table:
 *   head  -> patient band + column headers (repeat on every page)
 *   body  -> invoice blocks (Date / Token / Invoice / Payment are merged cells,
 *            services listed beside them, "Invoice subtotal" when > 1 service)
 *   foot  -> patient total (once, at the end)
 *
 * The PAYMENT cell shows the payment method (Cash / Card / ...) or, for
 * insurance, "Insurance (<provider>)" with the policy number underneath.
 */
const drawPatientBlock = (
    doc: jsPDF,
    y: number,
    group: PatientGroup,
    showDepartment: boolean,
): number => {
    // Keep the patient band + column headers + start of the first invoice together
    const first = group.invoices[0];
    const firstRows = first
        ? first.items.length + (first.items.length > 1 ? 1 : 0)
        : 1;
    y = ensureSpace(doc, y, 8 + 6 + Math.min(firstRows * 7, 70) + 4);

    const headers = showDepartment
        ? [
              'DATE',
              'VISIT TOKEN',
              'INVOICE',
              'PAYMENT',
              'SERVICE',
              'DEPARTMENT',
              'AMOUNT',
          ]
        : ['DATE', 'VISIT TOKEN', 'INVOICE', 'PAYMENT', 'SERVICE', 'AMOUNT'];
    const colCount = headers.length;
    const amountIndex = colCount - 1;

    const spanStyle = { valign: 'top' as const, fillColor: PALETTE.white };

    // ── Body rows + per-row metadata (used by the border drawing hook) ──
    const body: RowInput[] = [];
    const rowMeta: RowMeta[] = [];

    group.invoices.forEach((inv) => {
        const hasSubtotal = inv.items.length > 1;
        const span = inv.items.length + (hasSubtotal ? 1 : 0);

        inv.items.forEach((t, i) => {
            const row: any[] = [];

            if (i === 0) {
                row.push(
                    {
                        content: formatDate(inv.date),
                        rowSpan: span,
                        styles: spanStyle,
                    },
                    {
                        content: inv.visit_token,
                        rowSpan: span,
                        styles: spanStyle,
                    },
                    { content: inv.invoice, rowSpan: span, styles: spanStyle },
                    {
                        content: inv.paymentDetail
                            ? `${inv.paymentLabel}\n${inv.paymentDetail}`
                            : inv.paymentLabel,
                        rowSpan: span,
                        styles: { ...spanStyle, textColor: PALETTE.charcoal },
                    },
                );
            }

            row.push(t.service);
            if (showDepartment) row.push(t.department);
            row.push({ content: money(t.amount), styles: { halign: 'right' } });

            body.push(row);
            rowMeta.push({
                kind: 'line-item',
                blockEnd: !hasSubtotal && i === inv.items.length - 1,
            });
        });

        if (hasSubtotal) {
            const subStyle = {
                fontStyle: 'bold' as const,
                fillColor: PALETTE.tint,
                textColor: PALETTE.ink,
                halign: 'right' as const,
            };
            body.push([
                {
                    content: 'Invoice subtotal',
                    colSpan: showDepartment ? 2 : 1,
                    styles: {
                        ...subStyle,
                        textColor: PALETTE.charcoal,
                        fontSize: 7.5,
                    },
                },
                { content: money(inv.subtotal), styles: subStyle },
            ]);
            rowMeta.push({ kind: 'invoice-subtotal', blockEnd: true });
        }
    });

    // ── Head: patient band + column headers ──
    const bandRow = [
        {
            content: group.patient,
            colSpan: colCount,
            styles: {
                fillColor: PALETTE.band,
                textColor: PALETTE.ink,
                fontStyle: 'bold' as const,
                fontSize: 9.5,
                halign: 'left' as const,
                cellPadding: { top: 2.6, bottom: 2.6, left: 2, right: 2 },
            },
        },
    ];

    const patientSummary = `${group.transactionCount} ${plural(group.transactionCount)}  ·  ${group.invoices.length} ${pluralInvoice(group.invoices.length)}`;

    // ── Foot: patient total ──
    const footRow = [
        {
            content: 'Patient total',
            colSpan: colCount - 1,
            styles: { halign: 'right' as const },
        },
        {
            content: money(group.totalPaid),
            styles: { halign: 'right' as const },
        },
    ];

    autoTable(doc, {
        startY: y,
        margin: { left: MARGIN, right: MARGIN, top: MARGIN + 4, bottom: 18 },
        showHead: 'everyPage',
        showFoot: 'lastPage',
        theme: 'plain',
        head: [bandRow, headers],
        body,
        foot: [footRow],
        styles: {
            fontSize: 8,
            cellPadding: { top: 1.8, bottom: 1.8, left: 2, right: 2 },
            textColor: PALETTE.ink,
            lineWidth: 0,
            overflow: 'linebreak',
        },
        headStyles: {
            fillColor: PALETTE.white,
            textColor: PALETTE.muted,
            fontSize: 7,
            fontStyle: 'bold',
        },
        footStyles: {
            fillColor: PALETTE.tint,
            textColor: PALETTE.ink,
            fontStyle: 'bold',
            fontSize: 9,
        },
        columnStyles: {
            0: { cellWidth: 26 },
            1: { cellWidth: 34 },
            2: { cellWidth: 34 },
            3: { cellWidth: 56 },
            ...(showDepartment ? { 5: { cellWidth: 36 } } : {}),
            [amountIndex]: { halign: 'right', cellWidth: 34 },
        },
        didDrawCell: (data: CellHookData) => {
            const c = data.cell;
            const bottom = c.y + c.height;

            // Patient band: ink rule on top + right-aligned counts
            if (data.section === 'head' && data.row.index === 0) {
                drawSolidRule(doc, c.x, c.y, c.width, 0.4, PALETTE.ink);
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(7.5);
                doc.setTextColor(...PALETTE.charcoal);
                doc.text(
                    patientSummary,
                    c.x + c.width - 2,
                    c.y + c.height / 2 + 1,
                    {
                        align: 'right',
                    },
                );
            }

            // Column header row: ink rule underneath
            if (data.section === 'head' && data.row.index === 1) {
                drawSolidRule(doc, c.x, bottom, c.width, 0.4, PALETTE.ink);
            }

            // Body: dotted between services, solid at the end of each invoice
            if (data.section === 'body') {
                const m = rowMeta[data.row.index];
                const isSpanned = ((c as any).rowSpan ?? 1) > 1;
                if (isSpanned || m?.blockEnd) {
                    drawSolidRule(
                        doc,
                        c.x,
                        bottom,
                        c.width,
                        0.25,
                        PALETTE.rule,
                    );
                } else {
                    drawDottedRule(doc, c.x, bottom, c.width);
                }
            }

            // Foot: rule above and below the patient total
            if (data.section === 'foot') {
                drawSolidRule(doc, c.x, c.y, c.width, 0.4, PALETTE.ink);
                drawSolidRule(doc, c.x, bottom, c.width, 0.4, PALETTE.ink);
            }
        },
    });

    return lastY(doc) + 7;
};

/** Collections by payment channel (each cash method + each insurer) with share of total. */
const drawChannelBreakdown = (
    doc: jsPDF,
    y: number,
    data: CollectionsReportJson,
): number => {
    const pageWidth = doc.internal.pageSize.getWidth();
    const { summary } = data;

    // Cash split by method (Cash / Card / Mobile Money / Bank Transfer)
    const cashByMethod = new Map<string, { count: number; total: number }>();
    data.cash.transactions.forEach((t) => {
        const key = t.payment_method || 'Cash';
        const cur = cashByMethod.get(key) ?? { count: 0, total: 0 };
        cur.count += 1;
        cur.total += t.amount;
        cashByMethod.set(key, cur);
    });

    const rows: string[][] = [
        ...Array.from(cashByMethod.entries()).map(([method, v]) => [
            method,
            String(v.count),
            money(v.total),
            pct(v.total, summary.total_amount),
        ]),
        ...data.insurance.providers.map((p) => [
            `Insurance  –  ${p.provider}`,
            String(p.count),
            money(p.total),
            pct(p.total, summary.total_amount),
        ]),
    ];

    if (rows.length === 0) {
        rows.push(['No collections', '0', money(0), '0.0%']);
    }

    y = ensureSpace(doc, y, 16 + (rows.length + 2) * 7 + 6);

    // Title (right half)
    const tableX = pageWidth / 2;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...PALETTE.ink);
    doc.text('COLLECTIONS BY PAYMENT CHANNEL', tableX, y + 3);
    y += 6;

    const tableStartY = y;

    autoTable(doc, {
        startY: y,
        margin: { left: tableX, right: MARGIN, bottom: 18 },
        theme: 'plain',
        showFoot: 'lastPage',
        head: [['CHANNEL', 'TXNS', 'AMOUNT', 'SHARE']],
        body: rows,
        foot: [
            [
                'GRAND TOTAL',
                String(summary.total_transactions),
                money(summary.total_amount),
                summary.total_amount > 0 ? '100.0%' : '0.0%',
            ],
        ],
        styles: {
            fontSize: 8.5,
            cellPadding: { top: 2, bottom: 2, left: 2, right: 2 },
            textColor: PALETTE.ink,
            lineWidth: 0,
        },
        headStyles: {
            fillColor: PALETTE.white,
            textColor: PALETTE.muted,
            fontSize: 7,
            fontStyle: 'bold',
        },
        footStyles: {
            fillColor: PALETTE.tint,
            textColor: PALETTE.ink,
            fontStyle: 'bold',
            fontSize: 10,
        },
        columnStyles: {
            1: { halign: 'right', cellWidth: 20 },
            2: { halign: 'right', cellWidth: 40 },
            3: { halign: 'right', cellWidth: 22 },
        },
        didDrawCell: (hook: CellHookData) => {
            const c = hook.cell;
            const bottom = c.y + c.height;
            if (hook.section === 'head') {
                drawSolidRule(doc, c.x, bottom, c.width, 0.4, PALETTE.ink);
            } else if (hook.section === 'body') {
                drawDottedRule(doc, c.x, bottom, c.width);
            } else if (hook.section === 'foot') {
                drawSolidRule(doc, c.x, c.y, c.width, 0.4, PALETTE.ink);
                drawSolidRule(doc, c.x, bottom, c.width, 0.4, PALETTE.ink);
            }
        },
    });

    const endY = lastY(doc);

    // Sign-off lines on the left half, beside the breakdown (same page only)
    if (
        doc.getNumberOfPages() ===
        (doc as any).getCurrentPageInfo?.().pageNumber
    ) {
        const lineY = Math.min(endY - 4, tableStartY + 24);
        const lineW = 60;
        [
            { x: MARGIN, label: 'Prepared by' },
            { x: MARGIN + lineW + 12, label: 'Verified by' },
        ].forEach(({ x, label }) => {
            drawSolidRule(doc, x, lineY, lineW, 0.25, PALETTE.rule);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7.5);
            doc.setTextColor(...PALETTE.muted);
            doc.text(label, x, lineY + 4);
        });
    }

    return endY + 6;
};

const drawFooters = (doc: jsPDF, meta: CollectionsReportJson['meta']) => {
    const pageCount = doc.getNumberOfPages();
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();

    for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        drawSolidRule(
            doc,
            MARGIN,
            pageHeight - 12,
            pageWidth - MARGIN * 2,
            0.25,
            PALETTE.rule,
        );

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(...PALETTE.muted);
        doc.text(
            `${meta.hospital} · ${meta.title} · Confidential`,
            MARGIN,
            pageHeight - 7,
        );
        doc.text(
            `Page ${i} of ${pageCount}`,
            pageWidth - MARGIN,
            pageHeight - 7,
            {
                align: 'right',
            },
        );
    }
};

// ============================================
// MAIN EXPORT
// ============================================

/**
 * Builds and downloads the collections report.
 * Layout: summary -> ALL cash (by patient) -> ALL insurance (by insurer, then patient)
 * -> payment channel breakdown.
 * @param logo optional PNG data URL for the hospital logo
 */
export async function generateCollectionsReportPdf(
    raw: CollectionsReportJson,
    filename: string,
    logo?: string,
): Promise<void> {
    const data = normalize(raw);
    const doc = new jsPDF({
        orientation: 'landscape',
        unit: 'mm',
        format: 'a4',
    });
    const showDepartment = data.meta.all_departments;

    // ── Build the two sections separately so they never mix ──
    const cashTx: EnrichedTransaction[] = data.cash.transactions.map((t) => ({
        ...t,
        paymentChannel: 'Cash' as const,
        providerName: t.payment_method || 'Cash',
    }));
    const cashGroups = buildPatientGroups(cashTx);

    const providerSections: ProviderSection[] = [...data.insurance.providers]
        .sort((a, b) =>
            a.provider.localeCompare(b.provider, undefined, {
                sensitivity: 'base',
            }),
        )
        .map((p) => ({
            provider: p.provider,
            count: p.count,
            total: p.total,
            groups: buildPatientGroups(
                p.transactions.map((t) => ({
                    ...t,
                    paymentChannel: 'Insurance' as const,
                    providerName: p.provider,
                })),
            ),
        }));

    // Summary figures (a patient who paid both ways is counted once)
    const uniquePatients = new Set<string>();
    cashTx.forEach((t) => uniquePatients.add(normKey(t.patient)));
    data.insurance.providers.forEach((p) =>
        p.transactions.forEach((t) => uniquePatients.add(normKey(t.patient))),
    );

    const cashInvoices = countInvoices(cashGroups);
    const insuranceInvoices = providerSections.reduce(
        (s, p) => s + countInvoices(p.groups),
        0,
    );
    const insurancePatients = new Set<string>();
    data.insurance.providers.forEach((p) =>
        p.transactions.forEach((t) =>
            insurancePatients.add(normKey(t.patient)),
        ),
    );

    // ── Draw ──
    let y = drawLetterhead(doc, data.meta, logo);
    y = drawSummaryStrip(
        doc,
        data.summary,
        uniquePatients.size,
        cashInvoices + insuranceInvoices,
        y,
    );

    // 1) CASH — everything first
    y = drawSectionTitle(
        doc,
        y,
        'CASH COLLECTIONS',
        `${cashGroups.length} ${pluralPatient(cashGroups.length)}  ·  ${cashInvoices} ${pluralInvoice(cashInvoices)}  ·  ${money(data.summary.cash_total)}`,
    );

    if (cashGroups.length === 0) {
        y = drawEmptyNote(doc, y, 'No cash collections in this period.');
    } else {
        cashGroups.forEach((g) => {
            y = drawPatientBlock(doc, y, g, showDepartment);
        });
        y = drawSectionTotal(
            doc,
            y,
            'TOTAL CASH',
            data.summary.cash_count,
            data.summary.cash_total,
        );
    }

    // 2) INSURANCE — after all cash, one block per insurer
    y = drawSectionTitle(
        doc,
        y + 2,
        'INSURANCE COLLECTIONS',
        `${insurancePatients.size} ${pluralPatient(insurancePatients.size)}  ·  ${insuranceInvoices} ${pluralInvoice(insuranceInvoices)}  ·  ${money(data.summary.insurance_total)}`,
    );

    if (providerSections.length === 0) {
        y = drawEmptyNote(doc, y, 'No insurance collections in this period.');
    } else {
        providerSections.forEach((section) => {
            y = drawProviderTitle(
                doc,
                y,
                section.provider,
                `${section.groups.length} ${pluralPatient(section.groups.length)}  ·  ${section.count} ${plural(section.count)}  ·  ${money(section.total)}`,
            );

            section.groups.forEach((g) => {
                y = drawPatientBlock(doc, y, g, showDepartment);
            });
        });

        y = drawSectionTotal(
            doc,
            y,
            'TOTAL INSURANCE',
            data.summary.insurance_count,
            data.summary.insurance_total,
        );
    }

    // 3) Breakdown + sign-off
    drawChannelBreakdown(doc, y, data);

    drawFooters(doc, data.meta);
    doc.save(filename);
}
