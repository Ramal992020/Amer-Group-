import { useState } from 'react';
import { Copy, DoorClosed, DoorOpen } from 'lucide-react';
import {
  branchStatusName,
  buildBranchStatusMessage,
  localTimeInputValue,
} from '../lib/branchStatusMessage';
import type { BranchStatusKind } from '../lib/branchStatusMessage';
import { Modal, useToast } from './ui';

interface Props {
  account: string;
}

export function HomeMessageActions({ account }: Props) {
  const toast = useToast();
  const [messageKind, setMessageKind] = useState<BranchStatusKind | null>(null);
  const [time, setTime] = useState(localTimeInputValue);
  const branch = branchStatusName(account);

  const openComposer = (kind: BranchStatusKind) => {
    setTime(localTimeInputValue());
    setMessageKind(kind);
  };

  const closeComposer = () => setMessageKind(null);

  const copyMessage = async () => {
    if (!messageKind || !time) {
      toast('warning', 'اختار الوقت الأول');
      return;
    }

    const text = buildBranchStatusMessage(messageKind, account, time);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API is unavailable');
      await navigator.clipboard.writeText(text);
    } catch {
      let copied = false;
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      } finally {
        textarea.remove();
      }

      if (!copied) {
        toast('error', 'تعذّر نسخ الرسالة. حدّد النص من المعاينة وانسخه يدويًا.');
        return;
      }
    }

    toast('success', `تم نسخ رسالة ${messageKind === 'Opening' ? 'الفتح' : 'الغلق'}`);
    closeComposer();
  };

  const preview = messageKind ? buildBranchStatusMessage(messageKind, account, time) : '';

  return (
    <>
      <button
        type="button"
        onClick={() => openComposer('Opening')}
        className="btn btn-neutral flex h-[68px] w-full flex-col gap-1.5 px-1 text-[11px] sm:h-auto sm:flex-row sm:px-3 sm:text-[13px]"
        aria-label="إنشاء ونسخ رسالة فتح"
      >
        <DoorOpen className="size-[18px] text-emerald-600" strokeWidth={2.2} />
        <span>رسالة فتح</span>
      </button>
      <button
        type="button"
        onClick={() => openComposer('Close')}
        className="btn btn-neutral flex h-[68px] w-full flex-col gap-1.5 px-1 text-[11px] sm:h-auto sm:flex-row sm:px-3 sm:text-[13px]"
        aria-label="إنشاء ونسخ رسالة غلق"
      >
        <DoorClosed className="size-[18px] text-brand-600" strokeWidth={2.2} />
        <span>رسالة غلق</span>
      </button>

      <Modal
        open={messageKind !== null}
        onClose={closeComposer}
        title={messageKind === 'Opening' ? 'رسالة فتح' : 'رسالة غلق'}
        subtitle={`Mohamed El-Ramal · ${branch}`}
        maxWidth="max-w-md"
      >
        <div className="space-y-4 p-5">
          <label className="field-label block">
            اختار الوقت
            <input
              aria-label="وقت الرسالة"
              className="field mt-1 text-left font-bold tnum"
              dir="ltr"
              type="time"
              required
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          </label>

          <div className="rounded-2xl border border-ink-100 bg-ink-50 p-4">
            <p className="text-[11px] font-extrabold uppercase tracking-wide text-ink-400">معاينة الرسالة</p>
            <pre
              dir="ltr"
              className="mt-2 select-text whitespace-pre-wrap text-left font-sans text-[14px] font-bold leading-7 text-ink-900"
            >
              {preview}
            </pre>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={closeComposer} className="btn btn-neutral">
              إلغاء
            </button>
            <button type="button" onClick={() => void copyMessage()} className="btn btn-primary">
              <Copy className="size-4" />
              نسخ الرسالة
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
