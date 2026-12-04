import React, { useState, useEffect, useRef } from 'react';
import { Calendar } from 'lucide-react';
import { formatDateDDMMYYYY, toHtmlDateISO } from '../utils/formatters';

interface DateInputINProps {
  id?: string;
  value?: string | null;
  onChange: (isoDate: string) => void;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  className?: string;
}

/**
 * Indian dd/mm/yyyy Date Input backed by Asia/Kolkata ISO storage (YYYY-MM-DD).
 * Displays `dd/mm/yyyy` cleanly regardless of browser OS locale while offering a calendar picker button.
 */
export const DateInputIN: React.FC<DateInputINProps> = ({
  id,
  value,
  onChange,
  disabled = false,
  required = false,
  placeholder = 'dd/mm/yyyy',
  className = ''
}) => {
  const isoValue = toHtmlDateISO(value);
  const formattedDisplay = formatDateDDMMYYYY(value);
  const [text, setText] = useState<string>(formattedDisplay);
  const [focused, setFocused] = useState(false);
  const nativePickerRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!focused) {
      setText(formatDateDDMMYYYY(value));
    }
  }, [value, focused]);

  const handleTextChange = (raw: string) => {
    setText(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      onChange('');
      return;
    }
    const match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
    if (match) {
      const dd = Number(match[1]);
      const mm = Number(match[2]);
      const yyyy = Number(match[3]);
      if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12 && yyyy >= 1900 && yyyy <= 2100) {
        const d = new Date(Date.UTC(yyyy, mm - 1, dd));
        if (d.getUTCFullYear() === yyyy && d.getUTCMonth() === mm - 1 && d.getUTCDate() === dd) {
          onChange(`${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`);
        }
      }
    }
  };

  const handleBlur = () => {
    setFocused(false);
    setText(formatDateDDMMYYYY(value));
  };

  return (
    <div className="relative flex items-center">
      <input
        id={id}
        type="text"
        lang="en-IN"
        inputMode="numeric"
        required={required}
        disabled={disabled}
        placeholder={placeholder}
        value={text}
        onFocus={() => setFocused(true)}
        onBlur={handleBlur}
        onChange={(e) => handleTextChange(e.target.value)}
        className={`w-full pr-9 ${className || 'px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20 disabled:bg-muted'}`}
      />
      <input
        ref={nativePickerRef}
        type="date"
        lang="en-IN"
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        value={isoValue}
        onChange={(e) => {
          const picked = e.target.value;
          onChange(picked);
          setText(formatDateDDMMYYYY(picked));
        }}
        className="sr-only"
      />
      <button
        type="button"
        disabled={disabled}
        aria-label="Open calendar date picker"
        title="Pick date (dd/mm/yyyy)"
        onClick={() => {
          const el = nativePickerRef.current;
          if (!el || disabled) return;
          if (typeof (el as any).showPicker === 'function') {
            try {
              (el as any).showPicker();
            } catch {
              el.click();
            }
          } else {
            el.click();
          }
        }}
        className="absolute right-2 p-1 rounded text-muted-foreground hover:text-primary disabled:opacity-40"
      >
        <Calendar className="h-4 w-4" />
      </button>
    </div>
  );
};
