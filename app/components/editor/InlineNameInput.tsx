import { useRef, useState } from 'react';
import { Input } from '@components/ui/input';

// 名前のインライン編集（ダブルクリックで開始）
// Enter / フォーカスアウトで確定、Esc でキャンセル。空の名前は無視する
export function InlineNameInput({
  initialName,
  onCommit,
  onClose,
}: {
  initialName: string;
  onCommit: (name: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initialName);
  const doneRef = useRef(false);

  const finish = (commit: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    const trimmed = value.trim();
    if (commit && trimmed && trimmed !== initialName) {
      onCommit(trimmed);
    }
    onClose();
  };

  return (
    <Input
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(false);
        }
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      aria-label="名前"
      className="h-6 flex-1 min-w-0 px-1.5 py-0 text-sm font-medium"
    />
  );
}
