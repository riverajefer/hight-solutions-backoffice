import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { Prisma } from '../../generated/prisma';

/**
 * Venta sin IVA de un ítem de OP (`oi` = order_items, `o` = orders).
 *
 * 1. El total del ítem ya es `cantidad × precio unitario`, sin IVA.
 * 2. El descuento vive en la OP: se reparte entre sus ítems según el valor de
 *    cada uno. Así la suma de los ítems de una OP es `subtotal - descuento`, la
 *    cifra «Vendido (sin IVA)» del Tablero Comercial y de Ventas por Asesor.
 * 3. Se descuenta la parte anulada en anulaciones parciales: un ítem anulado no
 *    es un producto vendido. Es la única diferencia con el Tablero Comercial,
 *    que no resta las anulaciones parciales en su cifra de ventas.
 */
export const ITEM_NET_AMOUNT_SQL = Prisma.sql`(
  oi.total
  * CASE WHEN o.subtotal > 0 THEN 1 - o.discount_amount / o.subtotal ELSE 1 END
  * CASE WHEN oi.quantity > 0 THEN 1 - oi.annulled_quantity / oi.quantity ELSE 1 END
)`;

/** Mes `YYYY-MM` en hora Colombia (las fechas se guardan en UTC). */
const bogotaMonth = (column: Prisma.Sql) =>
  Prisma.sql`TO_CHAR(DATE_TRUNC('month', (${column} AT TIME ZONE 'UTC') AT TIME ZONE 'America/Bogota'), 'YYYY-MM')`;

export interface ProductSalesFilters {
  gte: Date;
  lte: Date;
  advisorId?: string;
  productionAreaId?: string;
  categoryId?: string;
  includeDrafts: boolean;
}

export interface ProductAdvisorRow {
  productId: string | null;
  productName: string | null;
  categoryName: string | null;
  unit: string | null;
  advisorId: string;
  amount: number;
  orders: number;
  lines: number;
  quantity: number;
}

export interface ProductSalesTotalsRow {
  amount: number;
  orders: number;
  lines: number;
}

export interface AreaSalesRow {
  areaId: string | null;
  areaName: string | null;
  amount: number;
  lines: number;
}

export interface ProductMonthRow {
  productId: string | null;
  month: string;
  amount: number;
}

export interface OptionRow {
  id: string;
  name: string;
}

@Injectable()
export class ProductSalesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Condiciones comunes. `withDate = false` deja solo el piso `gte` (para la
   * evolución mensual, que no sigue el período elegido).
   */
  private where(f: ProductSalesFilters, withDate = true): Prisma.Sql {
    const parts: Prisma.Sql[] = [
      Prisma.sql`o.status::text <> 'ANULADO'`,
      withDate
        ? Prisma.sql`o.order_date >= ${f.gte} AND o.order_date <= ${f.lte}`
        : Prisma.sql`o.order_date >= ${f.gte}`,
    ];
    if (!f.includeDrafts) parts.push(Prisma.sql`o.status::text <> 'DRAFT'`);
    if (f.advisorId) parts.push(Prisma.sql`o.created_by_id = ${f.advisorId}`);
    if (f.categoryId) parts.push(Prisma.sql`p.category_id = ${f.categoryId}`);
    if (f.productionAreaId) {
      parts.push(Prisma.sql`EXISTS (
        SELECT 1 FROM order_item_production_areas fa
        WHERE fa."orderItemId" = oi.id AND fa."productionAreaId" = ${f.productionAreaId}
      )`);
    }
    return Prisma.join(parts, ' AND ');
  }

  /** Venta por producto y asesor. Una sola consulta alimenta ranking, tabla y detalle. */
  async byProductAndAdvisor(f: ProductSalesFilters): Promise<ProductAdvisorRow[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        product_id: string | null;
        product_name: string | null;
        category_name: string | null;
        unit: string | null;
        advisor_id: string;
        amount: string;
        orders: bigint;
        lines: bigint;
        quantity: string;
      }>
    >`
      SELECT oi.product_id, p.name AS product_name, pc.name AS category_name,
             p.price_unit AS unit, o.created_by_id AS advisor_id,
             COALESCE(SUM(${ITEM_NET_AMOUNT_SQL}), 0)::text AS amount,
             COUNT(DISTINCT o.id) AS orders,
             COUNT(*) AS lines,
             COALESCE(SUM(oi.quantity - oi.annulled_quantity), 0)::text AS quantity
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN products p ON p.id = oi.product_id
      LEFT JOIN product_categories pc ON pc.id = p.category_id
      WHERE ${this.where(f)}
      GROUP BY oi.product_id, p.name, pc.name, p.price_unit, o.created_by_id
    `;
    return rows.map((r) => ({
      productId: r.product_id,
      productName: r.product_name,
      categoryName: r.category_name,
      unit: r.unit,
      advisorId: r.advisor_id,
      amount: Number(r.amount),
      orders: Number(r.orders),
      lines: Number(r.lines),
      quantity: Number(r.quantity),
    }));
  }

  /** Totales del período. Las OP se cuentan aparte: una OP con dos productos es una sola OP. */
  async totals(f: ProductSalesFilters): Promise<ProductSalesTotalsRow> {
    const [row] = await this.prisma.$queryRaw<
      Array<{ amount: string; orders: bigint; lines: bigint }>
    >`
      SELECT COALESCE(SUM(${ITEM_NET_AMOUNT_SQL}), 0)::text AS amount,
             COUNT(DISTINCT o.id) AS orders,
             COUNT(*) AS lines
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN products p ON p.id = oi.product_id
      WHERE ${this.where(f)}
    `;
    return { amount: Number(row.amount), orders: Number(row.orders), lines: Number(row.lines) };
  }

  /**
   * Venta por área de producción. Un ítem con dos áreas cuenta entero en cada
   * una, así que las áreas no suman el total; los ítems sin área van aparte.
   */
  async byArea(f: ProductSalesFilters): Promise<AreaSalesRow[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{ area_id: string | null; area_name: string | null; amount: string; lines: bigint }>
    >`
      SELECT pa.id AS area_id, pa.name AS area_name,
             COALESCE(SUM(${ITEM_NET_AMOUNT_SQL}), 0)::text AS amount,
             COUNT(*) AS lines
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN products p ON p.id = oi.product_id
      LEFT JOIN order_item_production_areas a ON a."orderItemId" = oi.id
      LEFT JOIN production_areas pa ON pa.id = a."productionAreaId"
      WHERE ${this.where(f)}
      GROUP BY pa.id, pa.name
    `;
    return rows.map((r) => ({
      areaId: r.area_id,
      areaName: r.area_name,
      amount: Number(r.amount),
      lines: Number(r.lines),
    }));
  }

  /** Venta mensual de unos productos desde `gte`, con los demás filtros aplicados. */
  async monthlyByProduct(
    f: ProductSalesFilters,
    productIds: Array<string | null>,
  ): Promise<ProductMonthRow[]> {
    const ids = productIds.filter((id): id is string => id !== null);
    const withNull = productIds.includes(null);
    if (!ids.length && !withNull) return [];
    const productCond = Prisma.sql`(${
      ids.length ? Prisma.sql`oi.product_id IN (${Prisma.join(ids)})` : Prisma.sql`FALSE`
    }${withNull ? Prisma.sql` OR oi.product_id IS NULL` : Prisma.empty})`;

    const rows = await this.prisma.$queryRaw<
      Array<{ product_id: string | null; month: string; amount: string }>
    >`
      SELECT oi.product_id, ${bogotaMonth(Prisma.sql`o.order_date`)} AS month,
             COALESCE(SUM(${ITEM_NET_AMOUNT_SQL}), 0)::text AS amount
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN products p ON p.id = oi.product_id
      WHERE ${this.where(f, false)} AND ${productCond}
      GROUP BY 1, 2
    `;
    return rows.map((r) => ({ productId: r.product_id, month: r.month, amount: Number(r.amount) }));
  }

  /**
   * Áreas con ítems de OP desde el inicio de datos. Las que nunca se usan en una
   * OP (Caja, Gerencia…) no aparecen en el filtro.
   */
  async areaOptions(since: Date): Promise<OptionRow[]> {
    return this.prisma.$queryRaw<OptionRow[]>`
      SELECT DISTINCT pa.id, pa.name
      FROM production_areas pa
      JOIN order_item_production_areas a ON a."productionAreaId" = pa.id
      JOIN order_items oi ON oi.id = a."orderItemId"
      JOIN orders o ON o.id = oi.order_id
      WHERE o.order_date >= ${since} AND o.status::text <> 'ANULADO'
      ORDER BY pa.name
    `;
  }

  /** Categorías con ventas desde el inicio de datos. */
  async categoryOptions(since: Date): Promise<OptionRow[]> {
    return this.prisma.$queryRaw<OptionRow[]>`
      SELECT DISTINCT pc.id, pc.name
      FROM product_categories pc
      JOIN products p ON p.category_id = pc.id
      JOIN order_items oi ON oi.product_id = p.id
      JOIN orders o ON o.id = oi.order_id
      WHERE o.order_date >= ${since} AND o.status::text <> 'ANULADO'
      ORDER BY pc.name
    `;
  }

  findUsers(ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, firstName: true, lastName: true, username: true },
    });
  }
}
