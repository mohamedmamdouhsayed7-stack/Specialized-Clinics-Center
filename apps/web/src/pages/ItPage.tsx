import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { RefreshCw, Save, Eye } from 'lucide-react';
import { itService, ApiError, InvoiceCounterPreview } from '../services/it.service';
import { useToast } from '../contexts/ToastContext';
import PageHeader from '../components/PageHeader';
import Skeleton from '../components/Skeleton';
import EmptyState from '../components/EmptyState';

function formatDateTime(dateString: string, language: string): string {
  return new Date(dateString).toLocaleString(language === 'ar' ? 'ar-KW' : 'en-KW', {
    timeZone: 'Asia/Kuwait',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

export default function ItPage() {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [targetNumber, setTargetNumber] = useState('');
  const [preview, setPreview] = useState<InvoiceCounterPreview | null>(null);
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // Keep the preview-expiry check fresh while a preview is on screen.
  useEffect(() => {
    if (!preview) return;
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [preview]);

  const { data: counter, isLoading: counterLoading, refetch: refetchCounter } = useQuery({
    queryKey: ['it-invoice-counter'],
    queryFn: () => itService.getInvoiceCounter(),
  });

  const { data: operations, isLoading: operationsLoading } = useQuery({
    queryKey: ['it-operations'],
    queryFn: () => itService.getOperations(),
  });

  const resetForm = () => {
    setTargetNumber('');
    setPreview(null);
    setReason('');
    setConfirmed(false);
  };

  const handlePreview = async () => {
    setPreviewing(true);
    setPreview(null);
    setConfirmed(false);
    try {
      const result = await itService.previewInvoiceCounter(targetNumber.trim());
      setPreview(result);
    } catch (error) {
      showToast({ type: 'error', message: error instanceof Error ? error.message : t('it.previewFailed') });
    } finally {
      setPreviewing(false);
    }
  };

  // A preview is single-use: once it expires or the counter state changed,
  // the operator must preview again before saving.
  const previewExpired = preview ? new Date(preview.previewExpiresAt).getTime() <= now : false;

  const handleSave = async () => {
    if (!preview?.allowed || previewExpired || !reason.trim() || !confirmed) return;
    setSaving(true);
    try {
      const result = await itService.setInvoiceCounter({
        targetNumber: targetNumber.trim(),
        previewToken: preview.previewToken,
        reason: reason.trim(),
        confirm: true,
      });
      showToast({
        type: 'success',
        message: t('it.counterUpdated', { from: result.previousNextNumber, to: result.nextNumber }),
      });
      resetForm();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['it-invoice-counter'] }),
        queryClient.invalidateQueries({ queryKey: ['it-operations'] }),
      ]);
    } catch (error) {
      const apiError = error as ApiError;
      if (apiError.status === 409 || apiError.status === 401) {
        // Stale or invalid preview: clear the confirmation and ask for a new one.
        showToast({ type: 'error', message: t('it.previewStale') });
        setPreview(null);
        setConfirmed(false);
      } else {
        showToast({ type: 'error', message: error instanceof Error ? error.message : t('it.updateFailed') });
      }
      await refetchCounter();
    } finally {
      setSaving(false);
    }
  };

  const canSave = Boolean(preview?.allowed && !previewExpired && reason.trim() && confirmed && !saving);

  return (
    <div className="page-container">
      <PageHeader
        title={t('sidebar.it')}
        subtitle={t('it.subtitle')}
        breadcrumbs={[{ label: t('sidebar.it') }]}
      />

      <div className="ui-card p-6 mb-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-[#102F63]">{t('it.counterTitle')}</h2>
          <button type="button" className="btn-secondary inline-flex items-center gap-2" onClick={() => refetchCounter()}>
            <RefreshCw className="w-4 h-4" />
            {t('it.refresh')}
          </button>
        </div>
        {counterLoading || !counter ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
            <div>
              <dt className="text-[#64748B]">{t('it.nextNumber')}</dt>
              <dd className="font-mono text-lg font-semibold text-[#102F63]" dir="ltr">{counter.nextNumber}</dd>
            </div>
            <div>
              <dt className="text-[#64748B]">{t('it.nextAvailableNumber')}</dt>
              <dd className="font-mono text-lg font-semibold text-[#102F63]" dir="ltr">{counter.nextAvailableNumber}</dd>
            </div>
            <div>
              <dt className="text-[#64748B]">
                {counter.pendingAllocation
                  ? t(`it.pendingKind.${counter.pendingAllocation.kind}`)
                  : t('it.pendingAllocation')}
              </dt>
              <dd className="font-mono text-lg font-semibold text-[#102F63]" dir="ltr">
                {counter.pendingAllocation?.number ?? '—'}
              </dd>
              {counter.pendingAllocation?.releasedAt && (
                <dd className="text-xs text-[#94A3B8]">
                  {formatDateTime(counter.pendingAllocation.releasedAt, i18n.language)}
                </dd>
              )}
            </div>
            <div>
              <dt className="text-[#64748B]">{t('it.readAt')}</dt>
              <dd className="text-[#334155]">{formatDateTime(counter.readAt, i18n.language)}</dd>
            </div>
          </dl>
        )}
        <p className="text-xs text-[#94A3B8] mt-4">{t('it.counterHint')}</p>
      </div>

      <div className="ui-card p-6 mb-6">
        <h2 className="text-lg font-semibold text-[#102F63] mb-4">{t('it.setCounterTitle')}</h2>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-[#334155] mb-1" htmlFor="it-target">
                {t('it.targetNumber')}
              </label>
              <input
                id="it-target"
                className="ui-input font-mono"
                dir="ltr"
                inputMode="numeric"
                placeholder="0000236"
                value={targetNumber}
                onChange={(event) => {
                  setTargetNumber(event.target.value);
                  setPreview(null);
                  setConfirmed(false);
                }}
              />
              <p className="text-xs text-[#94A3B8] mt-1">{t('it.targetRangeHint')}</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-[#334155] mb-1" htmlFor="it-reason">
                {t('it.reason')}
              </label>
              <textarea
                id="it-reason"
                className="ui-input min-h-[80px]"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={t('it.reasonPlaceholder')}
              />
            </div>
            <label className="flex items-start gap-2 text-sm text-[#334155]">
              <input
                type="checkbox"
                className="mt-1"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              <span>{t('it.confirmLabel')}</span>
            </label>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary inline-flex items-center gap-2" onClick={handlePreview} disabled={previewing || !targetNumber.trim()}>
                <Eye className="w-4 h-4" />
                {previewing ? t('it.previewing') : t('it.preview')}
              </button>
              <button type="button" className="btn-primary inline-flex items-center gap-2" onClick={handleSave} disabled={!canSave}>
                <Save className="w-4 h-4" />
                {saving ? t('it.saving') : t('it.save')}
              </button>
            </div>
          </div>

          <div>
            {!preview ? (
              <p className="text-sm text-[#64748B]">{t('it.previewHint')}</p>
            ) : (
              <div className={`rounded-lg border p-4 text-sm ${preview.allowed ? 'border-[#16803C]/40 bg-[#16803C]/5' : 'border-[#B91C1C]/40 bg-[#B91C1C]/5'}`}>
                <dl className="grid grid-cols-1 gap-2">
                  <div className="flex justify-between">
                    <dt className="text-[#64748B]">{t('it.currentNext')}</dt>
                    <dd className="font-mono font-semibold" dir="ltr">{preview.currentNextNumber}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-[#64748B]">{t('it.targetNext')}</dt>
                    <dd className="font-mono font-semibold" dir="ltr">{preview.targetNumber}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-[#64748B]">{t('it.direction')}</dt>
                    <dd>{t(`it.direction.${preview.direction}`)}</dd>
                  </div>
                  {preview.targetAlreadyUsed && (
                    <div className="flex justify-between text-[#B91C1C]">
                      <dt>{t('it.targetUsed')}</dt>
                      <dd>{t('it.yes')}</dd>
                    </div>
                  )}
                </dl>
                <p className={`mt-3 text-xs font-medium ${preview.allowed && !previewExpired ? 'text-[#16803C]' : 'text-[#B91C1C]'}`}>
                  {previewExpired
                    ? t('it.previewExpired')
                    : preview.allowed
                      ? t('it.previewAllowed')
                      : t('it.previewRejected')}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="ui-card p-6">
        <h2 className="text-lg font-semibold text-[#102F63] mb-4">{t('it.operationsTitle')}</h2>
        {operationsLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : !operations || operations.length === 0 ? (
          <EmptyState title={t('it.noOperations')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="ui-table">
              <thead>
                <tr>
                  <th>{t('it.colTime')}</th>
                  <th>{t('it.colUser')}</th>
                  <th>{t('it.colChange')}</th>
                  <th>{t('it.colReason')}</th>
                </tr>
              </thead>
              <tbody>
                {operations.map((op) => {
                  const before = op.beforeState as { nextNumber?: string } | null;
                  const after = op.afterState as { nextNumber?: string; reason?: string } | null;
                  return (
                    <tr key={op.id}>
                      <td className="px-4 py-3 text-gray-600 whitespace-nowrap">{formatDateTime(op.createdAt, i18n.language)}</td>
                      <td className="px-4 py-3 text-gray-900">{op.user ? `${op.user.name} (${op.user.email})` : '—'}</td>
                      <td className="px-4 py-3 font-mono text-sm" dir="ltr">
                        {before?.nextNumber ?? '—'} → {after?.nextNumber ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-gray-600">{after?.reason ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
