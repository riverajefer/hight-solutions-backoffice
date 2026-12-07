import { describe, expect, it } from 'vitest';
import { isOrderStatusEditable } from './orderEditability';

describe('isOrderStatusEditable', () => {
  it.each([
    'DRAFT',
    'CONFIRMED',
    'IN_PRODUCTION',
    'READY',
    'DELIVERED',
    'DELIVERED_ON_CREDIT',
    'WARRANTY',
  ] as const)('permite editar una OP en %s', (status) => {
    expect(isOrderStatusEditable(status)).toBe(true);
  });

  it.each(['PAID', 'ANULADO', 'RETURNED'] as const)(
    'no permite editar una OP en %s',
    (status) => {
      expect(isOrderStatusEditable(status)).toBe(false);
    },
  );
});
