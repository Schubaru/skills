/*
  THE PLATFORM'S DROPDOWN (the reviewer, 2026-10-28: "let's make all of our controls here and throughout
  the platform use better dropdown styles"). One picker for the platform's own controls: the
  in-app settings menu (`skin="app"`, our tokens) and the board, its Features box and admin
  (`skin="board"`, the rv palette, dark mode included). A quiet trigger, the value and a
  chevron, opening a list in the menus' own grammar: rows, the current one checked.
  Customer-facing fields keep the design system's Select.

  The list is portaled (fixed, flipped up when the space below is short) so a scrolling menu
  never clips it; a press inside it stops at the list, so the menu it sits in stays open, and
  Escape closes the list alone. Keyboard: arrows move, Enter or Space picks, Home and End jump.
*/
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export type MenuOption<V extends string> = { value: V; label: string }

const SKINS = {
  app: {
    trigger:
      'inline-flex max-w-full items-center gap-1.5 rounded-full border border-gray-200 bg-white py-1 pr-2 pl-3 text-[13px] font-bold text-foreground transition-colors hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50',
    chevron: 'size-3.5 shrink-0 text-gray-500 transition-transform',
    list: 'rounded-2xl border border-gray-200 bg-white p-1.5 text-[13px] shadow-large',
    option: 'flex cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2 font-bold text-muted-foreground',
    active: 'bg-gray-100 text-foreground',
    selected: 'text-foreground',
    check: 'size-3.5 shrink-0 text-foreground',
  },
  board: {
    trigger: 'rv-select-trigger',
    chevron: 'rv-select-chevron',
    list: 'rv-select-list',
    option: 'rv-select-opt',
    active: 'is-active',
    selected: 'is-on',
    check: 'rv-select-check',
  },
} as const

export function MenuSelect<V extends string>({
  value,
  options,
  onChange,
  label,
  skin,
  disabled = false,
  className,
}: {
  value: V
  options: readonly MenuOption<V>[]
  onChange: (next: V) => void
  /** The accessible name: the list has no visible heading of its own. */
  label: string
  skin: keyof typeof SKINS
  disabled?: boolean
  className?: string
}) {
  const s = SKINS[skin]
  const id = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [pos, setPos] = useState<CSSProperties | null>(null)
  const current = options.find((o) => o.value === value)

  const close = (refocus = true) => {
    setOpen(false)
    setPos(null)
    if (refocus) triggerRef.current?.focus()
  }
  const pick = (v: V) => {
    if (v !== value) onChange(v)
    close()
  }

  /* Under the trigger, right edges aligned, at least its width; above it when short of room. */
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const r = triggerRef.current?.getBoundingClientRect()
      const h = listRef.current?.offsetHeight ?? 0
      if (!r) return
      const below = window.innerHeight - r.bottom - 8
      const up = below < h && r.top > below
      setPos({
        position: 'fixed',
        zIndex: 1000,
        minWidth: r.width,
        right: Math.max(8, window.innerWidth - r.right),
        ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
      })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    listRef.current?.focus()
    const list = listRef.current
    /* A press inside the list stops there: the menu around the trigger closes on presses outside it. */
    const keep = (e: Event) => e.stopPropagation()
    list?.addEventListener('pointerdown', keep)
    list?.addEventListener('mousedown', keep)
    const away = (e: PointerEvent) => {
      if (!triggerRef.current?.contains(e.target as Node)) close(false)
    }
    /* Capture, so Escape closes the list before the menu around it hears it. */
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      e.preventDefault()
      close()
    }
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', esc, true)
    return () => {
      list?.removeEventListener('pointerdown', keep)
      list?.removeEventListener('mousedown', keep)
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', esc, true)
    }
  }, [open])

  const openList = () => {
    setActive(Math.max(0, options.findIndex((o) => o.value === value)))
    setOpen(true)
  }

  const onListKey = (e: ReactKeyboardEvent) => {
    const last = options.length - 1
    const move: Record<string, number> = { ArrowDown: Math.min(last, active + 1), ArrowUp: Math.max(0, active - 1), Home: 0, End: last }
    if (e.key in move) {
      e.preventDefault()
      setActive(move[e.key]!)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      pick(options[active]!.value)
    } else if (e.key === 'Tab') close(false)
  }

  /* The board's palette lives on `.rv-root`, so its list mounts there. */
  const host = skin === 'board' ? (triggerRef.current?.closest('.rv-root') ?? document.body) : document.body

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={`${label}: ${current?.label ?? ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        onClick={(e) => {
          /* A label around the trigger would forward the press back to it. */
          e.preventDefault()
          if (open) close()
          else openList()
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            openList()
          }
        }}
        className={[s.trigger, className].filter(Boolean).join(' ')}
      >
        <span className="truncate">{current?.label}</span>
        <ChevronDown className={s.chevron} style={open ? { transform: 'rotate(180deg)' } : undefined} aria-hidden />
      </button>
      {open &&
        createPortal(
          <ul
            ref={listRef}
            id={`${id}-list`}
            role="listbox"
            tabIndex={-1}
            aria-label={label}
            aria-activedescendant={`${id}-opt-${active}`}
            onKeyDown={onListKey}
            className={s.list}
            style={pos ?? { position: 'fixed', visibility: 'hidden' }}
          >
            {options.map((o, i) => {
              const on = o.value === value
              return (
                <li
                  key={o.value}
                  id={`${id}-opt-${i}`}
                  role="option"
                  aria-selected={on}
                  onPointerEnter={() => setActive(i)}
                  onClick={() => pick(o.value)}
                  className={[s.option, i === active && s.active, on && s.selected].filter(Boolean).join(' ')}
                >
                  <span className="truncate">{o.label}</span>
                  {on ? <Check className={s.check} aria-hidden /> : <span className={s.check} aria-hidden />}
                </li>
              )
            })}
          </ul>,
          host,
        )}
    </>
  )
}
