import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from '@mui/material';
import { LoadingButton } from '../../../components/common/LoadingButton';
import { useSingleFlight } from '../../../hooks/useSingleFlight';
import { formatCurrency } from '../../../utils/formatters';
import { useCancelRefundAuthorization } from '../hooks/useRefundRequests';

interface Props {
  open: boolean;
  onClose: () => void;
  refundId: string;
  refundAmount: string | number;
  orderNumber?: string;
}

/**
 * Cancela una devolución que gerencia autorizó pero Caja no ha pagado. Caso
 * típico: el cliente pidió la plata por demora y al final esperó el trabajo.
 * Como el dinero no ha salido, la orden queda exactamente como estaba.
 */
export const CancelRefundAuthorizationDialog: React.FC<Props> = ({
  open,
  onClose,
  refundId,
  refundAmount,
  orderNumber,
}) => {
  const [reason, setReason] = useState('');
  const cancelMutation = useCancelRefundAuthorization();

  useEffect(() => {
    if (open) setReason('');
  }, [open]);

  const trimmed = reason.trim();

  const handleConfirm = useSingleFlight(async () => {
    if (!trimmed) return;
    try {
      await cancelMutation.mutateAsync({
        id: refundId,
        dto: { reviewNotes: trimmed },
      });
      onClose();
    } catch {
      // El hook ya muestra el error; el diálogo queda abierto para reintentar.
    }
  });

  return (
    <Dialog
      open={open}
      onClose={cancelMutation.isPending ? undefined : onClose}
      maxWidth='sm'
      fullWidth
    >
      <DialogTitle>Cancelar devolución autorizada</DialogTitle>
      <DialogContent>
        <Typography variant='body2' sx={{ mb: 2 }}>
          La devolución de <strong>{formatCurrency(refundAmount)}</strong>
          {orderNumber ? ` de la orden ${orderNumber}` : ''}{' '}
          ya fue autorizada, pero Caja todavía no la ha pagado.
        </Typography>
        <Alert severity='info' sx={{ mb: 2 }}>
          Al cancelarla no sale dinero de la caja y la orden queda como está:
          con sus pagos, su estado y la comisión del asesor. Se avisa a quien la
          pidió y a Caja.
        </Alert>
        <TextField
          label='Motivo de la cancelación'
          placeholder='Ej.: el cliente sí esperó y se llevó el trabajo'
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          multiline
          minRows={2}
          fullWidth
          required
          autoFocus
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={cancelMutation.isPending}>
          Volver
        </Button>
        <LoadingButton
          variant='contained'
          color='error'
          onClick={handleConfirm}
          loading={cancelMutation.isPending}
          disabled={!trimmed}
        >
          Cancelar devolución
        </LoadingButton>
      </DialogActions>
    </Dialog>
  );
};

export default CancelRefundAuthorizationDialog;
