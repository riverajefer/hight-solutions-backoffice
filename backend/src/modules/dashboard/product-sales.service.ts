import { ForbiddenException, Injectable } from '@nestjs/common';
import { businessToday, endOfDay, startOfDay } from '../../common/utils/date-range.util';
import { CommercialDashboardRepository } from './commercial-dashboard.repository';
import { COMMERCIAL_DATA_START } from './commercial-dashboard.service';
import { ProductSalesQueryDto } from './dto/product-sales-query.dto';
import { ProductSalesFilters, ProductSalesRepository } from './product-sales.repository';

/** Productos con evolución mensual: los primeros del ranking por venta. */
export const TREND_PRODUCTS = 5;

export const NO_PRODUCT_NAME = 'Sin producto del catálogo';
export const NO_AREA_NAME = 'Sin área';

/**
 * Unidad legible o `null`. En el catálogo `price_unit` es texto libre y a veces
 * guarda un precio («8500», «35.000»): eso no es una unidad.
 */
export function cleanUnit(unit: string | null): string | null {
  const u = unit?.trim();
  if (!u || /^[\d.,\s$]+$/.test(u)) return null;
  return u;
}

/** Meses `YYYY-MM` desde `from` hasta `to`, ambos incluidos. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

interface ProductAcc {
  productId: string | null;
  name: string;
  categoryName: string | null;
  unit: string | null;
  amount: number;
  orders: number;
  lines: number;
  quantity: number;
  advisors: Array<{ advisorId: string; amount: number; orders: number }>;
}

const byAmountDesc = <T extends { amount: number }>(a: T, b: T) => b.amount - a.amount;

@Injectable()
export class ProductSalesService {
  constructor(
    private readonly repository: ProductSalesRepository,
    private readonly commercialRepository: CommercialDashboardRepository,
  ) {}

  async getProductSales(query: ProductSalesQueryDto, userId: string) {
    const canSeeAll = await this.commercialRepository.canReadAllAdvisors(userId);
    // Igual que el Tablero Comercial: pedir las cifras de otro asesor sin permiso
    // es un error, no un recorte silencioso.
    if (!canSeeAll && query.advisorId && query.advisorId !== userId) {
      throw new ForbiddenException('No tienes permiso para ver las ventas de otros asesores');
    }
    const advisorId = canSeeAll ? query.advisorId : userId;

    const requested = this.requestedDateRange(query);
    // Nada antes del inicio de datos (ver COMMERCIAL_DATA_START).
    const dateFrom =
      requested.dateFrom < COMMERCIAL_DATA_START ? COMMERCIAL_DATA_START : requested.dateFrom;
    const dateTo = requested.dateTo;
    const dataStart = startOfDay(COMMERCIAL_DATA_START)!;

    const filters: ProductSalesFilters = {
      gte: startOfDay(dateFrom)!,
      lte: endOfDay(dateTo)!,
      advisorId,
      productionAreaId: query.productionAreaId,
      categoryId: query.categoryId,
      includeDrafts: query.includeDrafts ?? true,
    };

    const [rows, totals, areaRows, areaOptions, categoryOptions, advisorOptions] =
      await Promise.all([
        this.repository.byProductAndAdvisor(filters),
        this.repository.totals(filters),
        this.repository.byArea(filters),
        this.repository.areaOptions(dataStart),
        this.repository.categoryOptions(dataStart),
        canSeeAll ? this.commercialRepository.findAdvisors() : Promise.resolve([]),
      ]);

    // ---- Producto: suma de sus filas por asesor ----
    const products = new Map<string, ProductAcc>();
    for (const r of rows) {
      const key = r.productId ?? '';
      let p = products.get(key);
      if (!p) {
        p = {
          productId: r.productId,
          name: r.productName ?? NO_PRODUCT_NAME,
          categoryName: r.categoryName,
          unit: cleanUnit(r.unit),
          amount: 0,
          orders: 0,
          lines: 0,
          quantity: 0,
          advisors: [],
        };
        products.set(key, p);
      }
      p.amount += r.amount;
      // Cada OP tiene un solo asesor: sumar las OP distintas por asesor no
      // cuenta dos veces la misma OP.
      p.orders += r.orders;
      p.lines += r.lines;
      p.quantity += r.quantity;
      p.advisors.push({ advisorId: r.advisorId, amount: r.amount, orders: r.orders });
    }
    const ranked = [...products.values()].filter((p) => p.amount > 0 || p.lines > 0).sort(byAmountDesc);

    // ---- Nombres de asesores ----
    const users = await this.repository.findUsers([...new Set(rows.map((r) => r.advisorId))]);
    const nameOf = new Map(users.map((u) => [u.id, this.displayName(u)]));

    // ---- Evolución mensual de los primeros productos ----
    const today = businessToday();
    const months = monthsBetween(COMMERCIAL_DATA_START.slice(0, 7), today.slice(0, 7));
    const top = ranked.slice(0, TREND_PRODUCTS);
    const monthRows = await this.repository.monthlyByProduct(
      { ...filters, gte: dataStart },
      top.map((p) => p.productId),
    );
    const monthly = top.map((p) => {
      const byMonth = new Map(
        monthRows.filter((m) => m.productId === p.productId).map((m) => [m.month, m.amount]),
      );
      return { productId: p.productId, name: p.name, values: months.map((m) => byMonth.get(m) ?? 0) };
    });

    return {
      period: {
        dateFrom,
        dateTo,
        requestedFrom: requested.dateFrom,
        clamped: requested.dateFrom < dateFrom,
      },
      dataStart: COMMERCIAL_DATA_START,
      scopedToOwn: !canSeeAll,
      advisorId: advisorId ?? null,
      filters: {
        productionAreaId: query.productionAreaId ?? null,
        categoryId: query.categoryId ?? null,
        includeDrafts: filters.includeDrafts,
      },
      totals: { ...totals, products: ranked.length },
      products: ranked.map((p) => ({
        ...p,
        advisors: p.advisors
          .sort(byAmountDesc)
          .map((a) => ({ ...a, name: nameOf.get(a.advisorId) ?? a.advisorId })),
      })),
      areas: areaRows
        .map((a) => ({ areaId: a.areaId, name: a.areaName ?? NO_AREA_NAME, amount: a.amount, lines: a.lines }))
        .sort(byAmountDesc),
      monthly: { months, series: monthly },
      options: {
        advisors: advisorOptions
          .filter((u) => u.isActive)
          .map((u) => ({ id: u.id, name: this.displayName(u) })),
        areas: areaOptions,
        categories: categoryOptions,
      },
    };
  }

  private displayName(u: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    username: string | null;
  }) {
    return `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.username || u.id;
  }

  private requestedDateRange(query: ProductSalesQueryDto) {
    let dateFrom = query.dateFrom?.slice(0, 10);
    let dateTo = query.dateTo?.slice(0, 10);
    if (!dateFrom || !dateTo) {
      const [year, month] = businessToday().split('-').map(Number);
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const mm = String(month).padStart(2, '0');
      dateFrom = `${year}-${mm}-01`;
      dateTo = `${year}-${mm}-${String(lastDay).padStart(2, '0')}`;
    }
    return { dateFrom, dateTo };
  }
}
