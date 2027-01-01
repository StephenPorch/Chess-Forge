import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

interface BottomSheetProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * Accessible mobile Bottom Sheet powered by native <dialog>:
 * - showModal() top-layer, inert background, native Esc / back-gesture dismiss & focus restoration
 * - closedby="any" with Safari pointerdown/pointerup outside-rect fallback
 * - overscroll-behavior: contain on dialog and ::backdrop (no body scroll lock)
 */
export const BottomSheet: React.FC<BottomSheetProps> = ({ open, title, onClose, children }) => {
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onCloseRef.current();
    };
    dialog.addEventListener('close', handleClose);

    // Light-dismiss fallback when native `closedby` is unsupported (e.g. Safari)
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      if (!('closedBy' in HTMLDialogElement.prototype)) {
        pressedOutside = isOutside(e);
      }
    };
    const onUp = (e: PointerEvent) => {
      if (!('closedBy' in HTMLDialogElement.prototype) && pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);

    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="cf-sheet"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="flex max-h-[84dvh] flex-col">
        <div className="flex flex-col items-center pt-2.5 pb-1">
          <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" aria-hidden="true" />
        </div>
        <div className="flex items-center justify-between gap-2 px-4 pb-2.5 pt-1">
          <h1 id={titleId} className="min-w-0 text-sm font-bold tracking-tight">
            {title}
          </h1>
          <form method="dialog">
            <button
              type="submit"
              className="cf-btn cf-btn-ghost flex h-11 w-11 shrink-0 items-center justify-center rounded-xl p-0"
              aria-label="Закрыть панель"
            >
              <X className="h-4 w-4" />
            </button>
          </form>
        </div>
        <div
          className="cf-scroll flex-1 px-4"
          style={{ paddingBottom: 'max(22px, env(safe-area-inset-bottom, 0px))' }}
        >
          {children}
        </div>
      </div>
    </dialog>
  );
};
