import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSnackbar } from 'notistack';
import { refundRequestsApi } from '../../../api/refund-requests.api';
import { ordersKeys } from './useOrders';
import type {
  CreateRefundRequestDto,
  ApproveRefundRequestDto,
  RejectRefundRequestDto,
  ExecuteRefundRequestDto,
} from '../../../types/refund-request.types';

// ============================================================
// QUERY KEYS
// ============================================================

export const refundRequestsKeys = {
  all: ['refund-requests'] as const,
  pending: () => [...refundRequestsKeys.all, 'pending'] as const,
  pendingExecution: () =>
    [...refundRequestsKeys.all, 'pending-execution'] as const,
  mine: () => [...refundRequestsKeys.all, 'mine'] as const,
  byOrder: (orderId: string) =>
    [...refundRequestsKeys.all, 'by-order', orderId] as const,
  detail: (id: string) => [...refundRequestsKeys.all, 'detail', id] as const,
};

// ============================================================
// QUERIES
// ============================================================

export const useRefundRequestsByOrder = (
  orderId: string | undefined,
  enabled = true,
) => {
  return useQuery({
    queryKey: refundRequestsKeys.byOrder(orderId ?? ''),
    queryFn: () => refundRequestsApi.findByOrder(orderId as string),
    enabled: !!orderId && enabled,
  });
};

export const usePendingRefundRequests = (enabled = true) => {
  return useQuery({
    queryKey: refundRequestsKeys.pending(),
    queryFn: () => refundRequestsApi.findPending(),
    enabled,
    refetchInterval: 30_000,
  });
};

/**
 * Devoluciones autorizadas por gerencia que esperan el pago de Caja.
 * Es la segunda sección del panel de Caja.
 */
export const usePendingExecutionRefundRequests = (enabled = true) => {
  return useQuery({
    queryKey: refundRequestsKeys.pendingExecution(),
    queryFn: () => refundRequestsApi.findPendingExecution(),
    enabled,
    refetchInterval: 30_000,
  });
};

export const useMyRefundRequests = (enabled = true) => {
  return useQuery({
    queryKey: refundRequestsKeys.mine(),
    queryFn: () => refundRequestsApi.findMy(),
    enabled,
  });
};

// ============================================================
// MUTATIONS
// ============================================================

export const useCreateRefundRequest = () => {
  const queryClient = useQueryClient();
  const { enqueueSnackbar } = useSnackbar();

  return useMutation({
    mutationFn: (dto: CreateRefundRequestDto) => refundRequestsApi.create(dto),
    onSuccess: (data) => {
      queryClient.invalidateQueries({
        queryKey: refundRequestsKeys.byOrder(data.orderId),
      });
      queryClient.invalidateQueries({
        queryKey: ordersKeys.detail(data.orderId),
      });
      queryClient.invalidateQueries({ queryKey: refundRequestsKeys.pending() });
      queryClient.invalidateQueries({ queryKey: refundRequestsKeys.mine() });
      enqueueSnackbar('Solicitud de devolución enviada para aprobación', {
        variant: 'success',
      });
    },
    onError: (error: any) => {
      const message =
        error?.response?.data?.message || 'Error al crear la solicitud';
      enqueueSnackbar(message, { variant: 'error' });
    },
  });
};

export const useApproveRefundRequest = () => {
  const queryClient = useQueryClient();
  const { enqueueSnackbar } = useSnackbar();

  return useMutation({
    mutationFn: ({
      id,
      dto,
    }: {
      id: string;
      dto?: ApproveRefundRequestDto;
    }) => refundRequestsApi.approve(id, dto),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: refundRequestsKeys.all });
      if (data.orderId) {
        queryClient.invalidateQueries({
          queryKey: ordersKeys.detail(data.orderId),
        });
      }
      enqueueSnackbar(
        'Devolución autorizada. Queda pendiente de pago en Caja.',
        { variant: 'success' },
      );
    },
    onError: (error: any) => {
      const message =
        error?.response?.data?.message || 'Error al aprobar la devolución';
      enqueueSnackbar(message, { variant: 'error' });
    },
  });
};

/**
 * Pagar una devolución autorizada. Es el único punto donde se mueve el dinero.
 */
export const useExecuteRefundRequest = () => {
  const queryClient = useQueryClient();
  const { enqueueSnackbar } = useSnackbar();

  return useMutation({
    mutationFn: ({ id, dto }: { id: string; dto?: ExecuteRefundRequestDto }) =>
      refundRequestsApi.execute(id, dto),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: refundRequestsKeys.all });
      if (data.orderId) {
        queryClient.invalidateQueries({
          queryKey: ordersKeys.detail(data.orderId),
        });
      }
      // El egreso cambia el arqueo de la sesión abierta.
      queryClient.invalidateQueries({ queryKey: ['cash-session'] });
      queryClient.invalidateQueries({ queryKey: ['cash-movements'] });
      enqueueSnackbar('Devolución pagada y registrada en caja', {
        variant: 'success',
      });
    },
    onError: (error: any) => {
      const message =
        error?.response?.data?.message || 'Error al pagar la devolución';
      enqueueSnackbar(message, { variant: 'error' });
    },
  });
};

export const useRejectRefundRequest = () => {
  const queryClient = useQueryClient();
  const { enqueueSnackbar } = useSnackbar();

  return useMutation({
    mutationFn: ({ id, dto }: { id: string; dto: RejectRefundRequestDto }) =>
      refundRequestsApi.reject(id, dto),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: refundRequestsKeys.all });
      if (data?.orderId) {
        queryClient.invalidateQueries({
          queryKey: ordersKeys.detail(data.orderId),
        });
      }
      enqueueSnackbar('Devolución rechazada', { variant: 'info' });
    },
    onError: (error: any) => {
      const message =
        error?.response?.data?.message || 'Error al rechazar la devolución';
      enqueueSnackbar(message, { variant: 'error' });
    },
  });
};

/**
 * Cancelar una devolución que gerencia autorizó pero Caja no ha pagado (p. ej.
 * el cliente al final esperó el trabajo). No mueve dinero.
 */
export const useCancelRefundAuthorization = () => {
  const queryClient = useQueryClient();
  const { enqueueSnackbar } = useSnackbar();

  return useMutation({
    mutationFn: ({ id, dto }: { id: string; dto: RejectRefundRequestDto }) =>
      refundRequestsApi.cancelAuthorization(id, dto),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: refundRequestsKeys.all });
      if (data?.orderId) {
        queryClient.invalidateQueries({
          queryKey: ordersKeys.detail(data.orderId),
        });
      }
      enqueueSnackbar('Devolución cancelada. Caja ya no debe pagarla.', {
        variant: 'info',
      });
    },
    onError: (error: any) => {
      const message =
        error?.response?.data?.message || 'Error al cancelar la devolución';
      enqueueSnackbar(message, { variant: 'error' });
    },
  });
};
