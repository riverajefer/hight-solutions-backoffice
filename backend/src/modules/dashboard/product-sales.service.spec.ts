import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  NO_AREA_NAME,
  NO_PRODUCT_NAME,
  ProductSalesService,
  cleanUnit,
  monthsBetween,
} from './product-sales.service';
import { ProductSalesRepository } from './product-sales.repository';
import { CommercialDashboardRepository } from './commercial-dashboard.repository';

const ME = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const DTF = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CAL = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

const row = (
  productId: string | null,
  advisorId: string,
  amount: number,
  orders = 1,
  extra: Partial<{ productName: string; unit: string | null; quantity: number }> = {},
) => ({
  productId,
  productName: productId ? (extra.productName ?? `Producto ${productId.slice(0, 3)}`) : null,
  categoryName: productId ? 'Cat' : null,
  unit: extra.unit ?? 'Und',
  advisorId,
  amount,
  orders,
  lines: orders,
  quantity: extra.quantity ?? orders,
});

describe('ProductSalesService', () => {
  let service: ProductSalesService;
  let repository: Record<string, jest.Mock>;
  let commercial: Record<string, jest.Mock>;

  beforeEach(async () => {
    repository = {
      byProductAndAdvisor: jest.fn().mockResolvedValue([]),
      totals: jest.fn().mockResolvedValue({ amount: 0, orders: 0, lines: 0 }),
      byArea: jest.fn().mockResolvedValue([]),
      monthlyByProduct: jest.fn().mockResolvedValue([]),
      areaOptions: jest.fn().mockResolvedValue([]),
      categoryOptions: jest.fn().mockResolvedValue([]),
      findUsers: jest.fn().mockResolvedValue([]),
    };
    commercial = {
      canReadAllAdvisors: jest.fn().mockResolvedValue(true),
      findAdvisors: jest.fn().mockResolvedValue([]),
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductSalesService,
        { provide: ProductSalesRepository, useValue: repository },
        { provide: CommercialDashboardRepository, useValue: commercial },
      ],
    }).compile();
    service = module.get(ProductSalesService);
  });

  describe('alcance por asesor', () => {
    it('sin permiso de ver a todos, pedir a otro asesor es 403', async () => {
      commercial.canReadAllAdvisors.mockResolvedValue(false);
      await expect(service.getProductSales({ advisorId: OTHER }, ME)).rejects.toThrow(ForbiddenException);
    });

    it('sin permiso de ver a todos, se filtra por el propio usuario', async () => {
      commercial.canReadAllAdvisors.mockResolvedValue(false);
      const res = await service.getProductSales({}, ME);
      expect(repository.byProductAndAdvisor).toHaveBeenCalledWith(expect.objectContaining({ advisorId: ME }));
      expect(res.scopedToOwn).toBe(true);
      expect(commercial.findAdvisors).not.toHaveBeenCalled();
    });

    it('con permiso, sin asesor elegido no se filtra', async () => {
      await service.getProductSales({}, ME);
      expect(repository.byProductAndAdvisor).toHaveBeenCalledWith(expect.objectContaining({ advisorId: undefined }));
    });
  });

  describe('filtros', () => {
    it('incluye borradores por defecto y respeta includeDrafts=false', async () => {
      await service.getProductSales({}, ME);
      expect(repository.totals).toHaveBeenLastCalledWith(expect.objectContaining({ includeDrafts: true }));
      await service.getProductSales({ includeDrafts: false }, ME);
      expect(repository.totals).toHaveBeenLastCalledWith(expect.objectContaining({ includeDrafts: false }));
    });

    it('recorta el periodo al inicio de datos y lo informa', async () => {
      const res = await service.getProductSales({ dateFrom: '2026-06-01', dateTo: '2026-09-30' }, ME);
      expect(res.period).toEqual({
        dateFrom: '2026-08-01',
        dateTo: '2026-09-30',
        requestedFrom: '2026-06-01',
        clamped: true,
      });
    });

    it('pasa área y categoría al repositorio', async () => {
      await service.getProductSales({ productionAreaId: DTF, categoryId: CAL }, ME);
      expect(repository.byArea).toHaveBeenCalledWith(
        expect.objectContaining({ productionAreaId: DTF, categoryId: CAL }),
      );
    });
  });

  describe('agregación', () => {
    it('suma las filas de cada producto por asesor y ordena por venta', async () => {
      repository.byProductAndAdvisor.mockResolvedValue([
        row(DTF, ME, 100, 2),
        row(DTF, OTHER, 300, 1),
        row(CAL, ME, 250, 4),
      ]);
      repository.findUsers.mockResolvedValue([
        { id: ME, firstName: 'Laura', lastName: 'Gómez', username: 'laura' },
        { id: OTHER, firstName: null, lastName: null, username: 'andres' },
      ]);
      const res = await service.getProductSales({}, ME);

      expect(res.products.map((p) => [p.productId, p.amount, p.orders])).toEqual([
        [DTF, 400, 3],
        [CAL, 250, 4],
      ]);
      expect(res.products[0].advisors).toEqual([
        { advisorId: OTHER, amount: 300, orders: 1, name: 'andres' },
        { advisorId: ME, amount: 100, orders: 2, name: 'Laura Gómez' },
      ]);
      expect(res.totals.products).toBe(2);
    });

    it('agrupa los ítems sin producto con un nombre propio', async () => {
      repository.byProductAndAdvisor.mockResolvedValue([row(null, ME, 50)]);
      const res = await service.getProductSales({}, ME);
      expect(res.products[0]).toMatchObject({ productId: null, name: NO_PRODUCT_NAME });
    });

    it('nombra los ítems sin área y ordena las áreas por venta', async () => {
      repository.byArea.mockResolvedValue([
        { areaId: null, areaName: null, amount: 10, lines: 1 },
        { areaId: DTF, areaName: 'DTF UV', amount: 90, lines: 5 },
      ]);
      const res = await service.getProductSales({}, ME);
      expect(res.areas.map((a) => a.name)).toEqual(['DTF UV', NO_AREA_NAME]);
    });

    it('pide la evolución solo de los 5 primeros, desde el inicio de datos y con todos los meses', async () => {
      const ids = ['1', '2', '3', '4', '5', '6'].map((d) => d.repeat(8) + '-0000-0000-0000-000000000000');
      repository.byProductAndAdvisor.mockResolvedValue(ids.map((id, i) => row(id, ME, 600 - i * 100)));
      repository.monthlyByProduct.mockResolvedValue([{ productId: ids[0], month: '2026-09', amount: 77 }]);

      const res = await service.getProductSales({ dateFrom: '2026-11-01', dateTo: '2026-11-30' }, ME);

      const [filters, requested] = repository.monthlyByProduct.mock.calls[0];
      expect(requested).toEqual(ids.slice(0, 5));
      expect(filters.gte.toISOString()).toBe('2026-08-01T05:00:00.000Z');
      expect(res.monthly.months[0]).toBe('2026-08');
      expect(res.monthly.series).toHaveLength(5);
      expect(res.monthly.series[0].values[1]).toBe(77);
      expect(res.monthly.series[1].values.every((v) => v === 0)).toBe(true);
    });
  });

  describe('utilidades', () => {
    it('cleanUnit descarta precios guardados como unidad', () => {
      expect(cleanUnit('Metro')).toBe('Metro');
      expect(cleanUnit(' M2 ')).toBe('M2');
      expect(cleanUnit('8500')).toBeNull();
      expect(cleanUnit('35.000')).toBeNull();
      expect(cleanUnit('')).toBeNull();
      expect(cleanUnit(null)).toBeNull();
    });

    it('monthsBetween cruza el cambio de año', () => {
      expect(monthsBetween('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
      expect(monthsBetween('2026-08', '2026-08')).toEqual(['2026-08']);
    });
  });
});
