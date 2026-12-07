import type { OrderStatus } from '../../../types/order.types';

/**
 * Estados en los que se muestra la acción «Editar» de una OP, en el detalle y
 * en la lista. Refleja la tabla `editable_order_statuses` del backend: en todos
 * estos estados se admiten solicitudes de edición, y el borrador se edita sin
 * ella.
 *
 * Quedan fuera:
 * - `PAID`: la configuración no admite edición (`allow_edit_requests = false`).
 * - `ANULADO` y `RETURNED`: son terminales.
 *
 * Antes cada pantalla tenía su propia lista y se desalinearon: el detalle
 * omitía «Entregada a crédito» y la lista bloqueaba «Entregada».
 */
export const EDITABLE_ORDER_STATUSES: readonly OrderStatus[] = [
  'DRAFT',
  'CONFIRMED',
  'IN_PRODUCTION',
  'READY',
  'DELIVERED',
  'DELIVERED_ON_CREDIT',
  'WARRANTY',
];

export function isOrderStatusEditable(status: OrderStatus): boolean {
  return EDITABLE_ORDER_STATUSES.includes(status);
}
