import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsOptional, IsUUID } from 'class-validator';

export class ProductSalesQueryDto {
  @ApiPropertyOptional({
    description: 'Inicio del período (YYYY-MM-DD). Por defecto, el primer día del mes en curso',
  })
  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @ApiPropertyOptional({
    description: 'Fin del período (YYYY-MM-DD). Por defecto, el último día del mes en curso',
  })
  @IsOptional()
  @IsDateString()
  dateTo?: string;

  @ApiPropertyOptional({
    description:
      'Acota a un asesor. Sin `read_all_advisors_tracking` solo se admite el propio id.',
  })
  @IsOptional()
  @IsUUID()
  advisorId?: string;

  @ApiPropertyOptional({
    description: 'Solo ítems asignados a esta área de producción',
  })
  @IsOptional()
  @IsUUID()
  productionAreaId?: string;

  @ApiPropertyOptional({ description: 'Solo productos de esta categoría' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({
    description: 'Incluir OP en borrador (por defecto sí, como Ventas por Asesor)',
    default: true,
  })
  @IsOptional()
  // Sin @Type(() => String), enableImplicitConversion convierte 'false' en true.
  @Type(() => String)
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  includeDrafts?: boolean;
}
