import * as XLSX from 'xlsx';
import { parsePhoneValue } from '../../../components/common/PhoneInputWithCountry';
import type {
  Client,
  ClientOrderHistory,
  ClientStats,
} from '../../../types/client.types';

/**
 * Estado de cuenta del cliente en Excel: una hoja con su ficha y los totales
 * que muestra la página de detalle, y otra con el historial completo de OPs.
 *
 * Se carga con `import()` desde la página para no meter `xlsx` en el bundle
 * del detalle de cliente.
 */

// Copia de las etiquetas de la página: importarlas de allá arrastraría la
// página entera a este chunk, y al revés metería `xlsx` en la página.
const ORDER_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Borrador',
  CONFIRMED: 'Confirmada',
  IN_PRODUCTION: 'En producción',
  READY: 'Lista',
  DELIVERED: 'Entregada',
  DELIVERED_ON_CREDIT: 'Entregada a crédito',
  WARRANTY: 'Garantía',
  PAID: 'Pagada',
  RETURNED: 'Devolución de dinero',
  ANULADO: 'Anulada',
};

const CURRENCY_FORMAT = '"$" #,##0';

const formatDate = (value?: string | null): string =>
  value ? new Date(value).toLocaleDateString('es-CO') : '';

const personName = (
  user: { firstName: string | null; lastName: string | null; email: string } | null,
): string => {
  if (!user) return '';
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  return name || user.email;
};

const formatPhone = (phone?: string | null): string => {
  if (!phone) return '';
  const { country, local } = parsePhoneValue(phone);
  return `+${country.dialCode} ${local}`;
};

/** Nombre de archivo seguro: sin caracteres que Windows/macOS rechazan. */
const safeFileName = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9-_ ]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'cliente';

/** Aplica el formato de moneda a las celdas numéricas de las columnas dadas. */
function applyCurrencyFormat(ws: XLSX.WorkSheet, cols: number[], fromRow: number) {
  const range = XLSX.utils.decode_range(ws['!ref'] ?? 'A1');
  for (let r = fromRow; r <= range.e.r; r++) {
    for (const c of cols) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && cell.t === 'n') cell.z = CURRENCY_FORMAT;
    }
  }
}

function buildClientSheet(client: Client, stats: ClientStats | undefined): XLSX.WorkSheet {
  const orders = stats?.orders ?? [];
  const isCompany = client.personType === 'EMPRESA';
  const advisors = (client.advisors ?? [])
    .map((a) => personName(a.advisor))
    .filter(Boolean)
    .join(', ');

  const rows: (string | number)[][] = [
    ['Información del cliente', ''],
    ['Nombre', client.name],
    ['Tipo de persona', isCompany ? 'Empresa' : 'Persona Natural'],
    [isCompany ? 'NIT' : 'Cédula', (isCompany ? client.nit : client.cedula) ?? ''],
    ['Encargado / Gerente', client.manager ?? ''],
    ['Email', client.email ?? ''],
    ['Teléfono', formatPhone(client.phone)],
    ['Teléfono fijo', client.landlinePhone ?? ''],
    ['Dirección', client.address ?? ''],
    ['Ciudad', client.city?.name ?? ''],
    ['Departamento', client.department?.name ?? ''],
    ['Asesores', advisors],
    ['Estado', client.isActive ? 'Activo' : 'Inactivo'],
    ['Fecha de creación', formatDate(client.createdAt)],
    ['Última actualización', formatDate(client.updatedAt)],
    ['Condición especial', client.specialCondition ?? ''],
    ['', ''],
    ['Resumen', ''],
    ['Total comprado', stats?.totalPurchased ?? 0],
    ['Órdenes en total', orders.length],
    ['OPs pendientes (saldo)', stats?.pendingBalance ?? 0],
    ['Órdenes por pagar', stats?.pendingOrdersCount ?? 0],
    ['Saldo a favor del cliente', stats?.saldoAFavor ?? 0],
    ['Última compra', formatDate(orders[0]?.orderDate)],
    ['', ''],
    ['Generado el', new Date().toLocaleString('es-CO')],
  ];

  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 28 }, { wch: 50 }];

  // Solo los montos llevan formato de moneda (no los conteos).
  const currencyLabels = new Set([
    'Total comprado',
    'OPs pendientes (saldo)',
    'Saldo a favor del cliente',
  ]);
  rows.forEach((row, r) => {
    if (!currencyLabels.has(String(row[0]))) return;
    const cell = ws[XLSX.utils.encode_cell({ r, c: 1 })];
    if (cell && cell.t === 'n') cell.z = CURRENCY_FORMAT;
  });

  return ws;
}

function buildOrdersSheet(orders: ClientOrderHistory[]): XLSX.WorkSheet {
  const headers = ['#', 'OP', 'Fecha', 'Asesor', 'Estado', 'Total', 'Abono', 'Saldo', 'Pago'];

  const rows: (string | number)[][] = orders.map((o, idx) => [
    idx + 1,
    o.orderNumber,
    formatDate(o.orderDate),
    personName(o.advisor),
    ORDER_STATUS_LABELS[o.status] ?? o.status,
    o.total,
    o.paidAmount,
    o.balance,
    o.balance <= 0 ? 'Pagada' : 'Pendiente',
  ]);

  if (orders.length > 0) {
    const sum = (pick: (o: ClientOrderHistory) => number) =>
      orders.reduce((acc, o) => acc + pick(o), 0);
    rows.push([
      'TOTALES',
      '',
      '',
      '',
      '',
      sum((o) => o.total),
      sum((o) => o.paidAmount),
      sum((o) => o.balance),
      '',
    ]);
  }

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  ws['!cols'] = [
    { wch: 6 },
    { wch: 16 },
    { wch: 12 },
    { wch: 30 },
    { wch: 20 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 11 },
  ];
  applyCurrencyFormat(ws, [5, 6, 7], 1);
  return ws;
}

/** Genera y descarga el estado de cuenta del cliente (.xlsx). */
export function exportClientStatement(client: Client, stats: ClientStats | undefined): void {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, buildClientSheet(client, stats), 'Cliente');
  XLSX.utils.book_append_sheet(wb, buildOrdersSheet(stats?.orders ?? []), 'Historial OPs');

  const today = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `Estado_de_cuenta_${safeFileName(client.name)}_${today}.xlsx`);
}
