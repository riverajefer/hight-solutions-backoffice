import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  alpha,
  useTheme,
} from '@mui/material';
import { Line, LineChart, ResponsiveContainer, Tooltip as RechartsTooltip, XAxis } from 'recharts';
import { DatePicker } from '@mui/x-date-pickers';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { endOfMonth, format, parseISO, startOfMonth, subMonths } from 'date-fns';
import { es } from 'date-fns/locale';
import LeaderboardIcon from '@mui/icons-material/Leaderboard';
import PaymentsIcon from '@mui/icons-material/Payments';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import Inventory2OutlinedIcon from '@mui/icons-material/Inventory2Outlined';
import DonutSmallIcon from '@mui/icons-material/DonutSmall';
import WorkspacePremiumIcon from '@mui/icons-material/WorkspacePremium';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { PageHeader } from '../../../components/common/PageHeader';
import { dashboardApi } from '../../../api/dashboard.api';
import { formatCurrency } from '../../../utils/formatters';
import { PERMISSIONS } from '../../../utils/constants';
import { useAuthStore } from '../../../store/authStore';
import type { ProductSalesResponse, ProductSalesRow } from '../../../types/dashboard.types';

// ---------------------------------------------------------------------------
// Periodo y filtros
// ---------------------------------------------------------------------------

type PeriodPreset = 'this_month' | 'last_month' | 'last_3' | 'since_start' | 'custom';

const PERIOD_LABELS: Record<PeriodPreset, string> = {
  this_month: 'Este mes',
  last_month: 'Mes anterior',
  last_3: 'Últimos 3 meses',
  since_start: 'Desde el inicio de datos',
  custom: 'Personalizado',
};

/** Mismo inicio de datos que el Tablero Comercial; el backend recorta igual. */
const DATA_START = '2026-08-01';

const ymd = (d: Date) => format(d, 'yyyy-MM-dd');

const presetRange = (preset: Exclude<PeriodPreset, 'custom'>) => {
  const today = new Date();
  switch (preset) {
    case 'this_month':
      return { from: ymd(startOfMonth(today)), to: ymd(endOfMonth(today)) };
    case 'last_month': {
      const prev = subMonths(today, 1);
      return { from: ymd(startOfMonth(prev)), to: ymd(endOfMonth(prev)) };
    }
    case 'last_3':
      return { from: ymd(startOfMonth(subMonths(today, 2))), to: ymd(endOfMonth(today)) };
    case 'since_start':
      return { from: DATA_START, to: ymd(endOfMonth(today)) };
  }
};

interface Filters {
  preset: PeriodPreset;
  custom: { from: string; to: string };
  advisorId: string;
  productionAreaId: string;
  categoryId: string;
  includeDrafts: boolean;
}

const DEFAULT_FILTERS: Filters = {
  preset: 'last_3',
  custom: presetRange('last_3'),
  advisorId: '',
  productionAreaId: '',
  categoryId: '',
  includeDrafts: true,
};

const STORAGE_KEY = 'product-sales-dashboard-filters';

const loadFilters = (): Filters => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_FILTERS;
    const saved = JSON.parse(raw) as Partial<Filters>;
    const merged = { ...DEFAULT_FILTERS, ...saved };
    return merged.preset in PERIOD_LABELS ? merged : DEFAULT_FILTERS;
  } catch {
    return DEFAULT_FILTERS;
  }
};

const isDefault = (f: Filters) =>
  f.preset === DEFAULT_FILTERS.preset &&
  !f.advisorId &&
  !f.productionAreaId &&
  !f.categoryId &&
  f.includeDrafts;

// ---------------------------------------------------------------------------
// Formato
// ---------------------------------------------------------------------------

/** $30,4 M · $850 mil — la cifra completa va en el tooltip. */
const compactCOP = (value: number) => {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `$${(value / 1_000_000).toLocaleString('es-CO', { maximumFractionDigits: 1 })} M`;
  if (abs >= 1_000) return `$${Math.round(value / 1_000).toLocaleString('es-CO')} mil`;
  return `$${Math.round(value)}`;
};

const Money: React.FC<{ value: number }> = ({ value }) => (
  <Tooltip title={formatCurrency(value, 0)} arrow>
    <span>{compactCOP(value)}</span>
  </Tooltip>
);

const num = (n: number, digits = 0) => n.toLocaleString('es-CO', { maximumFractionDigits: digits });
const pctOf = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)} %` : '—');
const tabular = { fontVariantNumeric: 'tabular-nums' } as const;
const monthTick = (ym: string) => format(parseISO(`${ym}-01`), 'MMM', { locale: es });

/** Igual que el Tablero Comercial: el tema fija padding 16px y pisa `size="small"`. */
const COMPACT_TABLE = {
  '& td, & th': { whiteSpace: 'nowrap', py: 0.75, px: 1.5, fontSize: '0.8125rem' },
  '& th': { fontSize: '0.75rem', fontWeight: 700, color: 'text.secondary', py: 1 },
} as const;

type Metric = 'amount' | 'orders' | 'quantity';
const METRIC_LABELS: Record<Metric, string> = { amount: 'Venta', orders: 'N.º de OP', quantity: 'Cantidad' };

const metricValue = (p: ProductSalesRow, m: Metric) => p[m];
const metricText = (p: ProductSalesRow, m: Metric): React.ReactNode =>
  m === 'amount' ? <Money value={p.amount} /> : m === 'orders' ? num(p.orders) : `${num(p.quantity, 1)}${p.unit ? ` ${p.unit}` : ''}`;

/** Cuántos productos, en orden de venta, hacen el 80 % del total. */
const paretoCount = (rows: ProductSalesRow[], total: number) => {
  let acc = 0;
  for (let i = 0; i < rows.length; i += 1) {
    acc += rows[i].amount;
    if (acc >= total * 0.8) return i + 1;
  }
  return rows.length;
};

// ---------------------------------------------------------------------------
// Piezas
// ---------------------------------------------------------------------------

const Kpi: React.FC<{ label: string; value: React.ReactNode; caption: string; icon: React.ReactNode; color: string }> = ({
  label,
  value,
  caption,
  icon,
  color,
}) => (
  <Card sx={{ p: 2.5, minWidth: 0, height: '100%' }}>
    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1 }}>
      <Typography variant="caption" color="text.secondary" fontWeight={700} sx={{ textTransform: 'uppercase', letterSpacing: 0.5 }}>
        {label}
      </Typography>
      <Box sx={{ p: 1, borderRadius: 2, bgcolor: alpha(color, 0.14), color, display: 'flex' }}>{icon}</Box>
    </Box>
    <Typography variant="h4" fontWeight={800} sx={{ mt: 1.5, ...tabular }}>
      {value}
    </Typography>
    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
      {caption}
    </Typography>
  </Card>
);

const Panel: React.FC<{ title: string; subtitle?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }> = ({
  title,
  subtitle,
  action,
  children,
}) => (
  <Card sx={{ p: { xs: 2, md: 3 }, minWidth: 0, height: '100%' }}>
    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1, mb: 2, flexWrap: 'wrap' }}>
      <Box>
        <Typography variant="h6" fontWeight={700}>
          {title}
        </Typography>
        {subtitle && (
          <Typography variant="body2" color="text.secondary">
            {subtitle}
          </Typography>
        )}
      </Box>
      {action}
    </Box>
    {children}
  </Card>
);

const Bar: React.FC<{
  label: string;
  value: React.ReactNode;
  share: number;
  color: string;
  rank?: number;
  selected?: boolean;
  onClick?: () => void;
}> = ({ label, value, share, color, rank, selected, onClick }) => {
  const theme = useTheme();
  return (
    <Box
      component={onClick ? 'button' : 'div'}
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1.6em minmax(0,1fr) auto', sm: '1.6em minmax(120px, 220px) minmax(0,1fr) minmax(76px, auto)' },
        gridTemplateAreas: { xs: '"rank label value" ". bar bar"', sm: '"rank label bar value"' },
        alignItems: 'center',
        columnGap: 1.5,
        rowGap: 0.5,
        width: '100%',
        px: 1,
        py: 0.5,
        border: 0,
        borderRadius: 1.5,
        font: 'inherit',
        color: 'inherit',
        textAlign: 'left',
        cursor: onClick ? 'pointer' : 'default',
        bgcolor: selected ? alpha(color, theme.palette.mode === 'dark' ? 0.14 : 0.08) : 'transparent',
        '&:hover': onClick ? { bgcolor: alpha(color, theme.palette.mode === 'dark' ? 0.1 : 0.06) } : undefined,
        '&:focus-visible': { outline: `2px solid ${color}`, outlineOffset: 1 },
      }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ gridArea: 'rank', textAlign: 'right', ...tabular }}>
        {rank ?? ''}
      </Typography>
      <Typography variant="body2" fontWeight={selected ? 800 : 600} noWrap title={label} sx={{ gridArea: 'label' }}>
        {label}
      </Typography>
      <Box sx={{ gridArea: 'bar', height: 18, borderRadius: 1, bgcolor: alpha(theme.palette.text.primary, 0.06), overflow: 'hidden' }}>
        <Box sx={{ width: `${Math.max(0, Math.min(1, share)) * 100}%`, height: '100%', bgcolor: color, transition: 'width .4s ease' }} />
      </Box>
      <Typography variant="body2" fontWeight={800} sx={{ gridArea: 'value', textAlign: 'right', ...tabular }}>
        {value}
      </Typography>
    </Box>
  );
};

const RANK_SIZE = 15;

const RankingPanel: React.FC<{
  rows: ProductSalesRow[];
  total: number;
  selectedKey: string | null;
  onSelect: (key: string) => void;
}> = ({ rows, total, selectedKey, onSelect }) => {
  const theme = useTheme();
  const [metric, setMetric] = useState<Metric>('amount');
  const sorted = useMemo(
    () => [...rows].sort((a, b) => metricValue(b, metric) - metricValue(a, metric)).slice(0, RANK_SIZE),
    [rows, metric],
  );
  const max = sorted[0] ? metricValue(sorted[0], metric) : 0;
  // La línea del 80 % solo tiene sentido ordenando por venta.
  const cutAt = metric === 'amount' ? paretoCount(rows, total) : -1;

  return (
    <Panel
      title={`Top ${RANK_SIZE} por ${METRIC_LABELS[metric].toLowerCase()}`}
      subtitle={metric === 'quantity' ? 'Cada producto en su propia unidad: no se comparan metros con unidades' : 'Haz clic en un producto para ver su detalle'}
      action={
        <ToggleButtonGroup size="small" exclusive value={metric} onChange={(_, v: Metric | null) => v && setMetric(v)}>
          {(Object.keys(METRIC_LABELS) as Metric[]).map((m) => (
            <ToggleButton key={m} value={m} sx={{ textTransform: 'none', px: 1.5 }}>
              {METRIC_LABELS[m]}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      }
    >
      {sorted.length === 0 ? (
        <Typography color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>
          No hay ventas con estos filtros.
        </Typography>
      ) : (
        <Stack spacing={0.25}>
          {sorted.map((p, i) => {
            const key = p.productId ?? '';
            return (
              <React.Fragment key={key}>
                <Bar
                  rank={i + 1}
                  label={p.name}
                  value={metricText(p, metric)}
                  share={max > 0 ? metricValue(p, metric) / max : 0}
                  color={key === selectedKey ? theme.palette.warning.main : theme.palette.primary.main}
                  selected={key === selectedKey}
                  onClick={() => onSelect(key)}
                />
                {i + 1 === cutAt && i + 1 < sorted.length && (
                  <Typography
                    variant="caption"
                    sx={{ borderTop: `1px dashed ${theme.palette.warning.main}`, color: 'warning.main', pt: 0.25, mt: 0.5, mb: 0.5 }}
                  >
                    Hasta aquí, el 80 % de la venta
                  </Typography>
                )}
              </React.Fragment>
            );
          })}
        </Stack>
      )}
    </Panel>
  );
};

const DetailPanel: React.FC<{ product: ProductSalesRow | undefined; total: number }> = ({ product, total }) => {
  const theme = useTheme();
  if (!product) return null;
  const max = product.advisors[0]?.amount ?? 0;
  return (
    <Panel
      title={product.name}
      subtitle={`${product.categoryName ?? 'Sin categoría'} · ${pctOf(product.amount, total)} de la venta`}
    >
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 1.5, mb: 2 }}>
        {[
          ['Venta', <Money key="v" value={product.amount} />],
          ['OP', num(product.orders)],
          ['Ticket por OP', <Money key="t" value={product.orders ? product.amount / product.orders : 0} />],
        ].map(([label, value]) => (
          <Box key={label as string}>
            <Typography variant="caption" color="text.secondary">
              {label}
            </Typography>
            <Typography fontWeight={800} sx={tabular}>
              {value}
            </Typography>
          </Box>
        ))}
      </Box>
      <Typography variant="subtitle2" fontWeight={700} sx={{ mb: 1 }}>
        Quién lo vende
      </Typography>
      <Stack spacing={0.25}>
        {product.advisors.slice(0, 6).map((a) => (
          <Bar
            key={a.advisorId}
            label={a.name}
            value={<Money value={a.amount} />}
            share={max > 0 ? a.amount / max : 0}
            color={theme.palette.info.main}
          />
        ))}
      </Stack>
    </Panel>
  );
};

const AreasPanel: React.FC<{ data: ProductSalesResponse }> = ({ data }) => {
  const theme = useTheme();
  const max = data.areas[0]?.amount ?? 0;
  return (
    <Panel title="Venta por área de producción" subtitle="Un ítem con dos áreas cuenta en las dos: las áreas no suman el total">
      <Stack spacing={0.25}>
        {data.areas.map((a) => (
          <Bar
            key={a.areaId ?? 'none'}
            label={a.name}
            value={<Money value={a.amount} />}
            share={max > 0 ? a.amount / max : 0}
            color={a.areaId ? theme.palette.secondary.main : theme.palette.text.disabled}
          />
        ))}
      </Stack>
    </Panel>
  );
};

const TrendPanel: React.FC<{ data: ProductSalesResponse }> = ({ data }) => {
  const theme = useTheme();
  const { months, series } = data.monthly;
  if (!series.length) return null;
  return (
    <Panel
      title="Evolución mensual de los 5 primeros"
      subtitle={`Venta sin IVA por mes desde ${format(parseISO(data.dataStart), "MMMM 'de' yyyy", { locale: es })}, con los mismos filtros salvo el período`}
    >
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0,1fr))', lg: 'repeat(5, minmax(0,1fr))' }, gap: 2.5 }}>
        {series.map((s) => {
          const points = months.map((m, i) => ({ month: m, amount: s.values[i] }));
          return (
            <Box key={s.productId ?? 'none'} sx={{ minWidth: 0 }}>
              <Typography variant="body2" fontWeight={700} noWrap title={s.name}>
                {s.name}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={tabular}>
                Último mes: <Money value={s.values[s.values.length - 1] ?? 0} />
              </Typography>
              <Box sx={{ height: 90 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={points} margin={{ top: 8, right: 6, bottom: 0, left: 6 }}>
                    <XAxis dataKey="month" tickFormatter={monthTick} tick={{ fontSize: 11 }} interval="preserveStartEnd" axisLine={false} tickLine={false} />
                    <RechartsTooltip
                      formatter={(v) => [formatCurrency(Number(v ?? 0), 0), 'Venta']}
                      labelFormatter={(ym) => format(parseISO(`${String(ym)}-01`), "MMMM 'de' yyyy", { locale: es })}
                    />
                    <Line type="monotone" dataKey="amount" stroke={theme.palette.primary.main} strokeWidth={2} dot={{ r: 2 }} />
                  </LineChart>
                </ResponsiveContainer>
              </Box>
            </Box>
          );
        })}
      </Box>
    </Panel>
  );
};

const TABLE_PAGE = 50;

const ProductsTable: React.FC<{ rows: ProductSalesRow[]; total: number; action?: React.ReactNode }> = ({ rows, total, action }) => {
  const [showAll, setShowAll] = useState(false);
  let acc = 0;
  const withAcc = rows.map((p) => {
    acc += p.amount;
    return { p, acc };
  });
  const visible = showAll ? withAcc : withAcc.slice(0, TABLE_PAGE);
  return (
    <Panel title="Todos los productos" subtitle="«Acumulado» es el Pareto: qué parte de la venta suman los productos hasta esa fila" action={action}>
      <TableContainer sx={{ mx: { xs: -2, md: -3 }, width: 'auto' }}>
        <Table size="small" sx={COMPACT_TABLE}>
          <TableHead>
            <TableRow>
              <TableCell align="right">#</TableCell>
              <TableCell>Producto</TableCell>
              <TableCell>Categoría</TableCell>
              <TableCell align="right">OP</TableCell>
              <TableCell align="right">Cantidad</TableCell>
              <TableCell align="right">Venta sin IVA</TableCell>
              <TableCell align="right">% del total</TableCell>
              <TableCell align="right">Ticket por OP</TableCell>
              <TableCell align="right">Acumulado</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {visible.map(({ p, acc: running }, i) => (
              <TableRow key={p.productId ?? 'none'} hover>
                <TableCell align="right" sx={tabular}>{i + 1}</TableCell>
                <TableCell>{p.name}</TableCell>
                <TableCell>{p.categoryName ?? '—'}</TableCell>
                <TableCell align="right" sx={tabular}>{num(p.orders)}</TableCell>
                <TableCell align="right" sx={tabular}>{num(p.quantity, 1)}{p.unit ? ` ${p.unit}` : ''}</TableCell>
                <TableCell align="right" sx={tabular}>{formatCurrency(p.amount, 0)}</TableCell>
                <TableCell align="right" sx={tabular}>{total > 0 ? `${((p.amount / total) * 100).toFixed(1)} %` : '—'}</TableCell>
                <TableCell align="right" sx={tabular}>{formatCurrency(p.orders ? p.amount / p.orders : 0, 0)}</TableCell>
                <TableCell align="right" sx={tabular}>{pctOf(running, total)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {rows.length > TABLE_PAGE && (
        <Box sx={{ textAlign: 'center', mt: 1.5 }}>
          <Button size="small" onClick={() => setShowAll((v) => !v)}>
            {showAll ? `Ver solo los primeros ${TABLE_PAGE}` : `Ver los ${rows.length} productos`}
          </Button>
        </Box>
      )}
    </Panel>
  );
};

// ---------------------------------------------------------------------------
// Página
// ---------------------------------------------------------------------------

const ProductSalesDashboardPage: React.FC = () => {
  const theme = useTheme();
  const { hasPermission } = useAuthStore();
  const canExport = hasPermission(PERMISSIONS.EXPORT_PRODUCT_SALES_DASHBOARD);
  const [filters, setFilters] = useState<Filters>(loadFilters);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
    } catch {
      // Sin localStorage los filtros simplemente no se recuerdan.
    }
  }, [filters]);

  const set = <K extends keyof Filters>(key: K, value: Filters[K]) => setFilters((f) => ({ ...f, [key]: value }));
  const range = filters.preset === 'custom' ? filters.custom : presetRange(filters.preset);

  const { data, isLoading, isFetching, isError } = useQuery({
    queryKey: ['product-sales-dashboard', range.from, range.to, filters.advisorId, filters.productionAreaId, filters.categoryId, filters.includeDrafts],
    queryFn: () =>
      dashboardApi.getProductSales({
        dateFrom: range.from,
        dateTo: range.to,
        advisorId: filters.advisorId || undefined,
        productionAreaId: filters.productionAreaId || undefined,
        categoryId: filters.categoryId || undefined,
        includeDrafts: filters.includeDrafts,
      }),
    placeholderData: keepPreviousData,
    staleTime: 1000 * 60 * 2,
  });

  const products = data?.products ?? [];
  const total = data?.totals.amount ?? 0;
  const selected = products.find((p) => (p.productId ?? '') === selectedKey) ?? products[0];
  const selectedProductKey = selected ? (selected.productId ?? '') : null;
  const pareto = paretoCount(products, total);

  const periodText = data
    ? `${format(parseISO(data.period.dateFrom), 'd MMM yyyy', { locale: es })} – ${format(parseISO(data.period.dateTo), 'd MMM yyyy', { locale: es })}`
    : '';
  const advisorName = data?.options.advisors.find((a) => a.id === filters.advisorId)?.name;
  const scope = data?.scopedToOwn ? 'Tus ventas' : advisorName ?? 'Todo el equipo';

  const handleExport = async () => {
    if (!data) return;
    setExporting(true);
    try {
      const { exportToExcel } = await import('../../../utils/excelExport');
      let running = 0;
      const rows = data.products.map((p, i) => {
        running += p.amount;
        return { ...p, rank: i + 1, share: total > 0 ? p.amount / total : 0, acc: total > 0 ? running / total : 0 };
      });
      exportToExcel(
        rows,
        [
          { key: 'rank', label: '#', defaultVisible: true, getValue: (r) => r.rank },
          { key: 'name', label: 'Producto', defaultVisible: true, getValue: (r) => r.name },
          { key: 'category', label: 'Categoría', defaultVisible: true, getValue: (r) => r.categoryName ?? '' },
          { key: 'orders', label: 'OP', defaultVisible: true, numeric: true, getValue: (r) => r.orders },
          { key: 'quantity', label: 'Cantidad', defaultVisible: true, getValue: (r) => Math.round(r.quantity * 100) / 100 },
          { key: 'unit', label: 'Unidad', defaultVisible: true, getValue: (r) => r.unit ?? '' },
          { key: 'amount', label: 'Venta sin IVA', defaultVisible: true, numeric: true, getValue: (r) => Math.round(r.amount) },
          { key: 'share', label: '% del total', defaultVisible: true, getValue: (r) => Math.round(r.share * 1000) / 10 },
          { key: 'ticket', label: 'Ticket por OP', defaultVisible: true, getValue: (r) => Math.round(r.orders ? r.amount / r.orders : 0) },
          { key: 'acc', label: '% acumulado', defaultVisible: true, getValue: (r) => Math.round(r.acc * 1000) / 10 },
        ],
        `productos-mas-vendidos_${data.period.dateFrom}_${data.period.dateTo}`,
        'Productos',
      );
    } finally {
      setExporting(false);
    }
  };

  return (
    <Box sx={{ pb: 3 }}>
      <PageHeader
        title="Productos más vendidos"
        subtitle={data ? `${scope} · ${periodText}` : undefined}
        icon={<LeaderboardIcon />}
        breadcrumbs={[{ label: 'Comercial' }, { label: 'Productos más vendidos' }]}
      />

      <Card sx={{ p: 2, mb: 3 }}>
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0,1fr))', lg: 'repeat(4, minmax(0,1fr))' },
            gap: 1.5,
            alignItems: 'center',
          }}
        >
          <TextField
            select
            size="small"
            label="Periodo (fecha de la OP)"
            value={filters.preset}
            onChange={(e) => {
              const next = e.target.value as PeriodPreset;
              setFilters((f) => ({ ...f, preset: next, custom: next === 'custom' ? range : f.custom }));
            }}
          >
            {(Object.keys(PERIOD_LABELS) as PeriodPreset[]).map((p) => (
              <MenuItem key={p} value={p}>
                {PERIOD_LABELS[p]}
              </MenuItem>
            ))}
          </TextField>
          {/* Siempre visibles: muestran el rango del atajo elegido y, al tocarlos, el periodo pasa a «Personalizado». */}
          <DatePicker
            label="Desde"
            value={parseISO(range.from)}
            minDate={parseISO(DATA_START)}
            maxDate={parseISO(range.to)}
            onChange={(v) =>
              v && !Number.isNaN(v.getTime()) && setFilters((f) => ({ ...f, preset: 'custom', custom: { from: ymd(v), to: range.to } }))
            }
            slotProps={{ textField: { size: 'small' } }}
          />
          <DatePicker
            label="Hasta"
            value={parseISO(range.to)}
            minDate={parseISO(range.from)}
            onChange={(v) =>
              v && !Number.isNaN(v.getTime()) && setFilters((f) => ({ ...f, preset: 'custom', custom: { from: range.from, to: ymd(v) } }))
            }
            slotProps={{ textField: { size: 'small' } }}
          />
          {data && !data.scopedToOwn ? (
            <TextField
              select
              size="small"
              label="Asesor"
              value={filters.advisorId}
              onChange={(e) => set('advisorId', e.target.value)}
              SelectProps={{ displayEmpty: true }}
              InputLabelProps={{ shrink: true }}
            >
              <MenuItem value="">Todo el equipo</MenuItem>
              {data.options.advisors.map((a) => (
                <MenuItem key={a.id} value={a.id}>
                  {a.name}
                </MenuItem>
              ))}
            </TextField>
          ) : data?.scopedToOwn ? (
            <Box>
              <Chip label="Ves solo tus ventas" variant="outlined" />
            </Box>
          ) : null}
          <TextField
            select
            size="small"
            label="Área de producción"
            value={filters.productionAreaId}
            onChange={(e) => set('productionAreaId', e.target.value)}
            SelectProps={{ displayEmpty: true }}
            InputLabelProps={{ shrink: true }}
          >
            <MenuItem value="">Todas las áreas</MenuItem>
            {(data?.options.areas ?? []).map((a) => (
              <MenuItem key={a.id} value={a.id}>
                {a.name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="Categoría"
            value={filters.categoryId}
            onChange={(e) => set('categoryId', e.target.value)}
            SelectProps={{ displayEmpty: true }}
            InputLabelProps={{ shrink: true }}
          >
            <MenuItem value="">Todas las categorías</MenuItem>
            {(data?.options.categories ?? []).map((c) => (
              <MenuItem key={c.id} value={c.id}>
                {c.name}
              </MenuItem>
            ))}
          </TextField>
          <FormControlLabel
            control={<Switch checked={filters.includeDrafts} onChange={(e) => set('includeDrafts', e.target.checked)} />}
            label="Incluir borradores"
          />
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mt: 1.5, flexWrap: 'wrap' }}>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flex: 1, minWidth: 240 }}>
            <InfoOutlinedIcon sx={{ fontSize: 16 }} />
            Venta sin IVA con el descuento de la OP repartido entre sus ítems y sin las anulaciones parciales. Cuenta desde el{' '}
            {format(parseISO(DATA_START), "d 'de' MMMM 'de' yyyy", { locale: es })}
            {data?.period.clamped ? '; el periodo elegido empieza antes.' : '.'}
          </Typography>
          {!isDefault(filters) && (
            <Button size="small" onClick={() => setFilters(DEFAULT_FILTERS)}>
              Limpiar filtros
            </Button>
          )}
        </Box>
      </Card>

      {isFetching && !isLoading && <LinearProgress sx={{ mb: 2, borderRadius: 1 }} />}
      {isLoading && (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
          <CircularProgress />
        </Box>
      )}
      {isError && !data && <Alert severity="error">No se pudo cargar el tablero. Intenta de nuevo en unos segundos.</Alert>}

      {data && (
        <Stack spacing={3}>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0,1fr))', lg: 'repeat(5, minmax(0,1fr))' }, gap: { xs: 2, md: 2.5 } }}>
            <Kpi label="Venta sin IVA" value={<Money value={total} />} caption={`${num(data.totals.lines)} ítems de OP`} icon={<PaymentsIcon />} color={theme.palette.info.main} />
            <Kpi label="OP" value={num(data.totals.orders)} caption="OP con al menos un ítem en el filtro" icon={<ReceiptLongIcon />} color={theme.palette.primary.main} />
            <Kpi label="Productos con venta" value={num(data.totals.products)} caption="Distintos en el periodo" icon={<Inventory2OutlinedIcon />} color={theme.palette.secondary.main} />
            <Kpi
              label="Hacen el 80 %"
              value={products.length ? `${pareto} de ${products.length}` : '—'}
              caption="Productos que suman el 80 % de la venta"
              icon={<DonutSmallIcon />}
              color={theme.palette.warning.main}
            />
            <Kpi
              label="Primer producto"
              value={products[0] ? pctOf(products[0].amount, total) : '—'}
              caption={products[0] ? `de la venta es ${products[0].name}` : 'Sin ventas'}
              icon={<WorkspacePremiumIcon />}
              color={theme.palette.success.main}
            />
          </Box>

          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1.6fr) minmax(0, 1fr)' }, gap: 3, alignItems: 'start' }}>
            <RankingPanel rows={products} total={total} selectedKey={selectedProductKey} onSelect={setSelectedKey} />
            <Stack spacing={3}>
              <DetailPanel product={selected} total={total} />
              <AreasPanel data={data} />
            </Stack>
          </Box>

          <TrendPanel data={data} />

          <ProductsTable
            rows={products}
            total={total}
            action={
              canExport && products.length > 0 ? (
                <Button size="small" variant="outlined" startIcon={<FileDownloadIcon />} onClick={handleExport} disabled={exporting}>
                  Exportar a Excel
                </Button>
              ) : undefined
            }
          />
        </Stack>
      )}
    </Box>
  );
};

export default ProductSalesDashboardPage;
