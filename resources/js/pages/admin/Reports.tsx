import { Head, usePage } from '@inertiajs/react';
import {
    Activity,
    AlertCircle,
    BarChart3,
    Building2,
    Calendar,
    CalendarCheck,
    CheckCircle2,
    Clock,
    FileText,
    Loader2,
    UserCheck,
    Users,
    Wallet,
    X,
    XCircle,
} from 'lucide-react';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import PageHeader from '@/components/PageHeader';
import ReusableTable from '@/components/ReusableTable';
import type { Column, Action } from '@/components/ReusableTable';
import AppLayout from '@/layouts/app-layout';
import type { BreadcrumbItem } from '@/types';
import Http from '@/utils/Http';
import { generateCollectionsReportPdf } from '@/utils/generateCollectionsReportPdf';
import type { CollectionsReportJson } from '@/utils/generateCollectionsReportPdf';

// ============================================
// TYPES
// ============================================

interface Report {
    id: string;
    name: string;
    category: string;
    description: string;
    icon: string;
    frequency: string;
    last_run: string | null;
    status: 'ready' | 'generating' | 'error';
}

interface DepartmentOption {
    id: number | string;
    name: string;
}

type RangeMode = 'day' | 'week' | 'month' | 'custom';

type PresetKey =
    | 'day'
    | 'yesterday'
    | 'last7'
    | 'week'
    | 'lastWeek'
    | 'last30'
    | 'month'
    | 'lastMonth';

// Longest range a single report may cover
const MAX_RANGE_DAYS = 366;

// ============================================
// BREADCRUMBS
// ============================================

const breadcrumbs: BreadcrumbItem[] = [
    { title: 'Admin', href: '/admin' },
    { title: 'Reports', href: '/admin/reports' },
];

// ============================================
// ICON MAP
// ============================================

const iconMap: Record<string, React.ReactNode> = {
    Users: <Users className="h-5 w-5" />,
    UserCheck: <UserCheck className="h-5 w-5" />,
    Activity: <Activity className="h-5 w-5" />,
    CalendarCheck: <CalendarCheck className="h-5 w-5" />,
    Clock: <Clock className="h-5 w-5" />,
    Wallet: <Wallet className="h-5 w-5" />,
    CheckCircle2: <CheckCircle2 className="h-5 w-5" />,
    XCircle: <XCircle className="h-5 w-5" />,
    FileText: <FileText className="h-5 w-5" />,
};

// ============================================
// ADMIN REPORTS
// ============================================

const reports: Report[] = [
    {
        id: 'collections-report',
        name: 'Collections Report',
        category: 'Financial',
        description:
            'All payments collected in the period. Cash is split by method (Cash, Card, Mobile Money, Bank Transfer) and insurance is grouped by provider, with subtotals and a grand total.',
        icon: 'Wallet',
        frequency: 'Daily',
        last_run: null,
        status: 'ready',
    },
];

// ============================================
// CATEGORY COLORS
// ============================================

const getCategoryColor = (category: string) => {
    const colors: Record<string, string> = {
        'Patient Flow': 'bg-blue-100 text-blue-700',
        Patients: 'bg-indigo-100 text-indigo-700',
        Visits: 'bg-green-100 text-green-700',
        Appointments: 'bg-purple-100 text-purple-700',
        Financial: 'bg-yellow-100 text-yellow-700',
        Operations: 'bg-gray-100 text-gray-700',
    };

    return colors[category] || 'bg-gray-100 text-gray-700';
};

// ============================================
// DATE HELPERS
// ============================================

const toISO = (d: Date) => {
    const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return z.toISOString().slice(0, 10);
};

/** Parse "YYYY-MM-DD" as a LOCAL date (new Date("YYYY-MM-DD") is UTC and can shift a day). */
const parseDate = (s: string) => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
};

const startOfWeek = (d: Date) => {
    const c = new Date(d);
    const day = c.getDay();
    const diff = c.getDate() - day + (day === 0 ? -6 : 1);
    c.setDate(diff);
    return c;
};

const endOfWeek = (d: Date) => {
    const s = startOfWeek(d);
    s.setDate(s.getDate() + 6);
    return s;
};

const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
const endOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth() + 1, 0);

const addDays = (d: Date, n: number) => {
    const c = new Date(d);
    c.setDate(c.getDate() + n);
    return c;
};

/** Inclusive number of days between two ISO dates. */
const countDays = (from: string, to: string) =>
    Math.round(
        (parseDate(to).getTime() - parseDate(from).getTime()) / 86400000,
    ) + 1;

const detectMode = (from: string, to: string): RangeMode => {
    if (!from || !to) return 'custom';
    const f = parseDate(from);
    const t = parseDate(to);
    if (toISO(f) === toISO(t)) return 'day';

    if (
        toISO(startOfWeek(f)) === toISO(startOfWeek(t)) &&
        toISO(endOfWeek(f)) === toISO(endOfWeek(t))
    )
        return 'week';

    if (
        f.getDate() === 1 &&
        toISO(startOfMonth(f)) === toISO(startOfMonth(t)) &&
        t.getDate() === endOfMonth(t).getDate()
    )
        return 'month';

    return 'custom';
};

const formatRangeLabel = (mode: RangeMode, from: string, to: string) => {
    const fmt = (d: string, opts: Intl.DateTimeFormatOptions) =>
        parseDate(d).toLocaleDateString('en-ZM', opts);

    if (mode === 'day')
        return fmt(from, {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            year: 'numeric',
        });
    if (mode === 'week')
        return `${fmt(from, { day: 'numeric', month: 'short' })} – ${fmt(to, {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
        })}`;
    if (mode === 'month') return fmt(from, { month: 'long', year: 'numeric' });
    return `${fmt(from, { day: 'numeric', month: 'short' })} – ${fmt(to, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
    })}`;
};

const presets: { key: PresetKey; label: string }[] = [
    { key: 'day', label: 'Today' },
    { key: 'yesterday', label: 'Yesterday' },
    { key: 'last7', label: 'Last 7 days' },
    { key: 'week', label: 'This week' },
    { key: 'lastWeek', label: 'Last week' },
    { key: 'last30', label: 'Last 30 days' },
    { key: 'month', label: 'This month' },
    { key: 'lastMonth', label: 'Last month' },
];

const rangeFromPreset = (key: PresetKey): { from: string; to: string } => {
    const now = new Date();
    switch (key) {
        case 'day':
            return { from: toISO(now), to: toISO(now) };
        case 'yesterday': {
            const y = addDays(now, -1);
            return { from: toISO(y), to: toISO(y) };
        }
        case 'last7':
            return { from: toISO(addDays(now, -6)), to: toISO(now) };
        case 'week':
            return { from: toISO(startOfWeek(now)), to: toISO(endOfWeek(now)) };
        case 'lastWeek': {
            const prev = addDays(startOfWeek(now), -7);
            return { from: toISO(prev), to: toISO(endOfWeek(prev)) };
        }
        case 'last30':
            return { from: toISO(addDays(now, -29)), to: toISO(now) };
        case 'month':
            return {
                from: toISO(startOfMonth(now)),
                to: toISO(endOfMonth(now)),
            };
        case 'lastMonth': {
            const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            return { from: toISO(prev), to: toISO(endOfMonth(prev)) };
        }
        default:
            return { from: toISO(now), to: toISO(now) };
    }
};

/** Returns an error message, or null when the range is valid. */
const validateRange = (from: string, to: string): string | null => {
    if (!from || !to) return 'Select both a start date and an end date.';
    if (
        Number.isNaN(parseDate(from).getTime()) ||
        Number.isNaN(parseDate(to).getTime())
    )
        return 'One of the dates is not valid.';
    if (parseDate(from) > parseDate(to))
        return 'The start date must be on or before the end date.';
    const days = countDays(from, to);
    if (days > MAX_RANGE_DAYS)
        return `A report can cover at most ${MAX_RANGE_DAYS} days (you selected ${days}).`;
    return null;
};

/** Pull the most useful message out of an API/network error. */
const extractErrorMessage = (e: any): string => {
    const data = e?.response?.data;

    if (data?.errors && typeof data.errors === 'object') {
        const first = Object.values(data.errors)[0];
        const msg = Array.isArray(first) ? first[0] : first;
        if (msg) return String(msg);
    }
    if (data?.message) return String(data.message);

    if (e?.response) {
        switch (e.response.status) {
            case 401:
                return 'Your session has expired. Please log in again.';
            case 403:
                return 'You do not have permission to run this report.';
            case 404:
                return 'This report is not available yet.';
            case 429:
                return 'Too many requests. Please wait a moment and try again.';
            case 500:
                return 'Server error while generating the report. Please try again.';
            default:
                return `Error ${e.response.status}: failed to generate report.`;
        }
    }
    if (e?.request)
        return 'Network error. Check your connection and try again.';
    return e?.message ?? 'Failed to generate report';
};

// ============================================
// REPORT MODAL
// ============================================

interface ReportModalProps {
    report: Report;
    from: string;
    to: string;
    departments: DepartmentOption[];
    departmentId: string;
    isRunning: boolean;
    error: string | null;
    onChangeRange: (from: string, to: string) => void;
    onChangeDepartment: (departmentId: string) => void;
    onClose: () => void;
    onRun: () => void;
}

const FOCUSABLE =
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function ReportModal({
    report,
    from,
    to,
    departments,
    departmentId,
    isRunning,
    error,
    onChangeRange,
    onChangeDepartment,
    onClose,
    onRun,
}: ReportModalProps) {
    const dialogRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const fromId = useId();
    const toId = useId();
    const deptId = useId();
    const validationId = useId();

    const mode = useMemo(() => detectMode(from, to), [from, to]);
    const validationError = useMemo(() => validateRange(from, to), [from, to]);
    const days = !validationError ? countDays(from, to) : 0;
    const includesFuture =
        !validationError && parseDate(to) > parseDate(toISO(new Date()));

    const departmentLabel =
        departments.find((d) => String(d.id) === departmentId)?.name ??
        'All departments';

    // Focus, scroll lock, and restore focus on close
    useEffect(() => {
        const previouslyFocused = document.activeElement as HTMLElement | null;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        dialogRef.current
            ?.querySelector<HTMLElement>('[data-autofocus]')
            ?.focus();

        return () => {
            document.body.style.overflow = previousOverflow;
            previouslyFocused?.focus?.();
        };
    }, []);

    // Escape closes; Tab stays inside the dialog
    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
            return;
        }

        if (e.key !== 'Tab') return;

        const nodes =
            dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
        if (!nodes || nodes.length === 0) return;

        const first = nodes[0];
        const last = nodes[nodes.length - 1];

        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!validationError && !isRunning) onRun();
    };

    const inputClass = (invalid: boolean) =>
        `w-full rounded-md border px-3 py-2 text-sm focus:ring-1 focus:outline-none disabled:bg-gray-50 ${
            invalid
                ? 'border-red-300 focus:border-red-500 focus:ring-red-500'
                : 'border-gray-200 focus:border-emerald-500 focus:ring-emerald-500'
        }`;

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                aria-busy={isRunning}
                onKeyDown={handleKeyDown}
                className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl bg-white shadow-2xl"
            >
                {/* Header */}
                <div className="flex items-start gap-3 border-b bg-slate-50 px-5 py-4">
                    <div
                        className={`rounded-lg p-2 ${getCategoryColor(
                            report.category,
                        )}`}
                    >
                        {iconMap[report.icon] || (
                            <FileText className="h-5 w-5" />
                        )}
                    </div>
                    <div className="min-w-0 flex-1">
                        <h3
                            id={titleId}
                            className="text-base font-semibold text-gray-900"
                        >
                            {report.name}
                        </h3>
                        <p className="text-xs text-gray-500">
                            Choose the period this report should cover
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={isRunning}
                        className="rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label="Close"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <form
                    onSubmit={handleSubmit}
                    className="flex min-h-0 flex-1 flex-col"
                >
                    {/* Body */}
                    <div className="space-y-5 overflow-y-auto px-5 py-4">
                        {/* Report description */}
                        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600">
                            {report.description}
                        </p>

                        {/* Department filter */}
                        <div>
                            <label
                                htmlFor={deptId}
                                className="mb-2 block text-xs font-medium tracking-wide text-gray-500 uppercase"
                            >
                                Department
                            </label>
                            <div className="relative">
                                <Building2 className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gray-400" />
                                <select
                                    id={deptId}
                                    value={departmentId}
                                    disabled={isRunning}
                                    onChange={(e) =>
                                        onChangeDepartment(e.target.value)
                                    }
                                    className={`${inputClass(false)} bg-white pl-9`}
                                >
                                    <option value="">All departments</option>
                                    {departments.map((d) => (
                                        <option key={d.id} value={String(d.id)}>
                                            {d.name}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        {/* Presets */}
                        <div>
                            <span className="mb-2 block text-xs font-medium tracking-wide text-gray-500 uppercase">
                                Quick ranges
                            </span>
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                {presets.map((p) => {
                                    const r = rangeFromPreset(p.key);
                                    const active =
                                        r.from === from && r.to === to;
                                    return (
                                        <button
                                            key={p.key}
                                            type="button"
                                            disabled={isRunning}
                                            aria-pressed={active}
                                            onClick={() =>
                                                onChangeRange(r.from, r.to)
                                            }
                                            className={`rounded-md border px-2 py-1.5 text-xs font-medium transition focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:outline-none disabled:opacity-50 ${
                                                active
                                                    ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                                                    : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50'
                                            }`}
                                        >
                                            {p.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Custom dates */}
                        <div>
                            <span className="mb-2 block text-xs font-medium tracking-wide text-gray-500 uppercase">
                                Custom range
                            </span>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label
                                        htmlFor={fromId}
                                        className="mb-1 block text-xs font-medium text-gray-600"
                                    >
                                        From
                                    </label>
                                    <input
                                        id={fromId}
                                        data-autofocus
                                        type="date"
                                        value={from}
                                        max={to || undefined}
                                        disabled={isRunning}
                                        aria-invalid={Boolean(validationError)}
                                        aria-describedby={
                                            validationError
                                                ? validationId
                                                : undefined
                                        }
                                        onChange={(e) =>
                                            onChangeRange(e.target.value, to)
                                        }
                                        className={inputClass(
                                            Boolean(validationError),
                                        )}
                                    />
                                </div>
                                <div>
                                    <label
                                        htmlFor={toId}
                                        className="mb-1 block text-xs font-medium text-gray-600"
                                    >
                                        To
                                    </label>
                                    <input
                                        id={toId}
                                        type="date"
                                        value={to}
                                        min={from || undefined}
                                        disabled={isRunning}
                                        aria-invalid={Boolean(validationError)}
                                        aria-describedby={
                                            validationError
                                                ? validationId
                                                : undefined
                                        }
                                        onChange={(e) =>
                                            onChangeRange(from, e.target.value)
                                        }
                                        className={inputClass(
                                            Boolean(validationError),
                                        )}
                                    />
                                </div>
                            </div>

                            {validationError && (
                                <p
                                    id={validationId}
                                    role="alert"
                                    className="mt-2 flex items-start gap-1.5 text-xs text-red-600"
                                >
                                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                    {validationError}
                                </p>
                            )}
                        </div>

                        {/* Summary */}
                        {!validationError && (
                            <div className="rounded-lg border border-emerald-100 bg-emerald-50/60 px-3 py-3">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-medium tracking-wide text-gray-500 uppercase">
                                        Report period
                                    </span>
                                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 capitalize">
                                        <Calendar className="h-3 w-3" />
                                        {mode}
                                    </span>
                                </div>
                                <p className="mt-1.5 text-sm font-semibold text-slate-800">
                                    {formatRangeLabel(mode, from, to)}
                                </p>
                                <p className="text-xs text-slate-500">
                                    {days} {days === 1 ? 'day' : 'days'}{' '}
                                    included · {departmentLabel}
                                </p>
                                {includesFuture && (
                                    <p className="mt-2 text-xs text-amber-700">
                                        This range includes future dates, so
                                        those days will have no records yet.
                                    </p>
                                )}
                            </div>
                        )}

                        {/* Server error */}
                        {error && (
                            <div
                                role="alert"
                                className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                            >
                                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                                <span>{error}</span>
                            </div>
                        )}
                    </div>

                    {/* Footer */}
                    <div className="flex items-center justify-between gap-2 border-t bg-slate-50 px-5 py-3">
                        <span className="hidden text-xs text-gray-400 sm:block">
                            The report downloads as a PDF
                        </span>
                        <div className="ml-auto flex gap-2">
                            <button
                                type="button"
                                onClick={onClose}
                                disabled={isRunning}
                                className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={isRunning || Boolean(validationError)}
                                className="inline-flex min-w-[130px] items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                            >
                                {isRunning ? (
                                    <>
                                        <Loader2 className="h-4 w-4 animate-spin" />
                                        Generating…
                                    </>
                                ) : (
                                    <>
                                        <FileText className="h-4 w-4" />
                                        Run Report
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </form>
            </div>
        </div>
    );
}

// ============================================
// MAIN COMPONENT
// ============================================

export default function Reports() {
    // `departments` is optional: pass it from the controller as [{ id, name }]
    const { departments = [] } = usePage().props as unknown as {
        departments?: DepartmentOption[];
    };

    const [selectedReport, setSelectedReport] = useState<Report | null>(null);

    const [from, setFrom] = useState<string>(() => toISO(new Date()));
    const [to, setTo] = useState<string>(() => toISO(new Date()));
    const [departmentId, setDepartmentId] = useState<string>('');

    const [isRunning, setIsRunning] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const openReport = (report: Report) => {
        setError(null);
        setSelectedReport(report);
    };

    const closeModal = () => {
        if (isRunning) return;
        setSelectedReport(null);
        setError(null);
    };

    const handleChangeRange = (nextFrom: string, nextTo: string) => {
        setFrom(nextFrom);
        setTo(nextTo);
        if (error) setError(null);
    };

    const handleChangeDepartment = (next: string) => {
        setDepartmentId(next);
        if (error) setError(null);
    };

    const handleRunReport = async () => {
        if (!selectedReport || isRunning) return;

        // Guard against bypassing the disabled button (e.g. Enter key)
        if (validateRange(from, to)) return;

        setIsRunning(true);
        setError(null);

        try {
            const { data } = await Http.post<CollectionsReportJson>(
                '/admin/reports/generate',
                {
                    report_type: selectedReport.id,
                    from,
                    to,
                    mode: detectMode(from, to),
                    department_id: departmentId || null,
                },
            );

            const safeName = selectedReport.name
                .replace(/[^a-z0-9]+/gi, '-')
                .toLowerCase();

            await generateCollectionsReportPdf(
                data,
                `${safeName}-${data.meta.from}_to_${data.meta.to}.pdf`,
            );

            setSelectedReport(null);
        } catch (e: any) {
            setError(extractErrorMessage(e));
        } finally {
            setIsRunning(false);
        }
    };

    const columns: Column<Report>[] = [
        {
            id: 'name',
            label: 'Report',
            minWidth: 280,
            sortable: true,
            format: (_v: unknown, row: Report) => (
                <div className="flex items-center gap-3">
                    <div
                        className={`rounded-lg p-2 ${getCategoryColor(
                            row.category,
                        )}`}
                    >
                        {iconMap[row.icon] || <FileText className="h-5 w-5" />}
                    </div>

                    <div>
                        <p className="text-sm font-medium text-gray-900">
                            {row.name}
                        </p>
                    </div>
                </div>
            ),
        },
        {
            id: 'category',
            label: 'Category',
            minWidth: 140,
            sortable: true,
            format: (value: string) => (
                <span
                    className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${getCategoryColor(
                        value,
                    )}`}
                >
                    {value}
                </span>
            ),
        },
        {
            id: 'description',
            label: 'Description',
            minWidth: 320,
            format: (value: string) => (
                <span className="text-sm text-gray-500">{value}</span>
            ),
        },
        {
            id: 'frequency',
            label: 'Frequency',
            minWidth: 110,
            align: 'center',
            sortable: true,
            format: (value: string) => (
                <span className="text-sm text-gray-600">{value}</span>
            ),
        },
        {
            id: 'status',
            label: 'Status',
            minWidth: 100,
            align: 'center',
            sortable: true,
            format: () => (
                <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-700">
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    Ready
                </span>
            ),
        },
    ];

    const actions: Action<Report>[] = [
        {
            label: 'Run Report',
            icon: <FileText className="h-4 w-4" />,
            color: 'primary',
            variant: 'contained',
            onClick: openReport,
        },
    ];

    return (
        <AppLayout breadcrumbs={breadcrumbs}>
            <Head title="Admin Reports" />
            <PageHeader
                title="Admin Reports"
                icon={<BarChart3 />}
                subtitle="Collections and financial reports across all departments"
            />
            <div className="min-h-screen bg-slate-100">
                <div className="p-4">
                    <div className="mt-4 overflow-hidden rounded-lg shadow-sm">
                        <ReusableTable
                            columns={columns}
                            data={reports}
                            actions={actions}
                            title="Available Reports"
                            searchPlaceholder="Search reports..."
                            defaultRowsPerPage={10}
                            defaultOrderBy="name"
                            defaultOrder="asc"
                            emptyMessage="No reports found"
                            filterPlaceholder="Filter reports..."
                        />
                    </div>
                </div>
            </div>

            {selectedReport && (
                <ReportModal
                    report={selectedReport}
                    from={from}
                    to={to}
                    departments={departments}
                    departmentId={departmentId}
                    isRunning={isRunning}
                    error={error}
                    onChangeRange={handleChangeRange}
                    onChangeDepartment={handleChangeDepartment}
                    onClose={closeModal}
                    onRun={handleRunReport}
                />
            )}
        </AppLayout>
    );
}
