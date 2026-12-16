import { useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { cn } from '../utils/cn';

interface Props {
  id: string;
  options: string[];
  value: string;
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (value: string) => void;
}

const normalize = (value: string) => value.trim().toLocaleLowerCase();

/** Searchable, keyboard-accessible name picker for the front-desk form. */
export function SearchableNameSelect({ id, options, value, query, onQueryChange, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const listboxId = `${id}-options`;
  const normalizedQuery = normalize(query);
  const filteredOptions = options.filter((name) => normalize(name).includes(normalizedQuery));
  const validSelection = options.includes(value) && value === query;

  const selectOption = (name: string) => {
    onSelect(name);
    setOpen(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && filteredOptions.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((current) => current < 0 ? 0 : Math.min(current + 1, filteredOptions.length - 1));
      return;
    }

    if (event.key === 'ArrowUp' && filteredOptions.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((current) => current < 0 ? filteredOptions.length - 1 : Math.max(current - 1, 0));
      return;
    }

    if (event.key === 'Enter' && open && (activeIndex >= 0 || (normalizedQuery && !validSelection))) {
      event.preventDefault();
      const exactMatch = filteredOptions.find((name) => normalize(name) === normalizedQuery);
      const option = filteredOptions[activeIndex] ?? exactMatch ?? (filteredOptions.length === 1 ? filteredOptions[0] : undefined);
      if (option) selectOption(option);
      else if (filteredOptions.length > 0) setActiveIndex(0);
      return;
    }

    if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  return (
    <div
      className="relative"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
          setActiveIndex(-1);
        }
      }}
    >
      <div className="relative">
        <Search className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
        <input
          id={id}
          type="text"
          role="combobox"
          aria-label="البحث عن اسم السيلز أو المدير"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={open && activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined}
          aria-invalid={normalizedQuery.length > 0 && !validSelection}
          autoComplete="off"
          required
          dir="auto"
          className="field pl-10 pr-10 text-right"
          style={{ fontSize: '16px' }}
          value={query}
          onFocus={() => {
            setOpen(true);
            setActiveIndex(-1);
          }}
          onChange={(event) => {
            onQueryChange(event.target.value);
            setOpen(true);
            setActiveIndex(-1);
          }}
          onKeyDown={handleKeyDown}
          placeholder="اكتب جزءًا من الاسم للبحث..."
        />
        <ChevronDown className={cn('pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-400 transition', open && 'rotate-180')} />
      </div>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="الأسماء المطابقة"
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-xl border border-ink-200 bg-white p-1 shadow-xl"
        >
          {filteredOptions.length > 0 ? filteredOptions.map((name, index) => (
            <div
              key={name}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={value === name}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => selectOption(name)}
              className={cn(
                'flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-right text-sm font-semibold transition',
                index === activeIndex ? 'bg-brand-50 text-brand-700' : 'text-ink-800 hover:bg-ink-50',
              )}
            >
              <span className="min-w-0 flex-1 truncate">{name}</span>
              {value === name && <Check className="size-4 shrink-0 text-brand-600" />}
            </div>
          )) : (
            <p role="status" className="px-3 py-3 text-center text-xs font-semibold text-ink-400">
              {options.length === 0 ? 'لا توجد أسماء نشطة للاختيار' : 'لا توجد أسماء مطابقة'}
            </p>
          )}
        </div>
      )}

      {normalizedQuery && !validSelection && !open && (
        <p className="mt-1 text-[11px] font-semibold text-amber-700">اختر الاسم من النتائج للتأكيد.</p>
      )}
    </div>
  );
}
