import { useEffect, useRef, useState } from 'react'
import type { PlaceSuggestion, SearchFormState, SortKey } from '../types'
import { autocompletePlace } from '../api'
import { ALL_SOURCE_IDS, SOURCES } from '../sources'
import type { SourceId } from '../sources'
import { ALL_PREFERENCE_KEYS, PREFERENCE_CATEGORIES } from '../preferences'

interface Props {
  form: SearchFormState
  onChange: (patch: Partial<SearchFormState>) => void
  onApply: (next: SearchFormState) => void
  onSearch: () => void
  loading: boolean
}

function Field({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="form-field">
      <label>{label}</label>
      {children}
    </div>
  )
}

export function SearchForm({ form, onChange, onApply, onSearch, loading }: Props) {
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([])
  const [open, setOpen] = useState(false)
  const [showMore, setShowMore] = useState(false)
  const [activeIdx, setActiveIdx] = useState(-1)
  const [prefOpen, setPrefOpen] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const onLocationInput = async (q: string) => {
    onChange({ locationName: q, center: null })
    if (!q.trim()) {
      setSuggestions([])
      setOpen(false)
      return
    }
    const res = await autocompletePlace(q)
    setSuggestions(res)
    setOpen(true)
    setActiveIdx(-1)
  }

  const pick = (s: PlaceSuggestion) => {
    // aynı adlı ilçeler (Chuo, Kita...) için şehirle birlikte; koordinat şehir kapsamını belirler
    const name = [...new Set([s.name, s.city].filter((x) => x && x.trim()))].join(', ')
    onChange({ locationName: name || s.label, center: { lat: s.lat, lng: s.lng } })
    setOpen(false)
    setSuggestions([])
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open || suggestions.length === 0) {
      if (e.key === 'Enter') {
        setOpen(false)
        onSearch()
      }
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx((i) => (i + 1) % suggestions.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx((i) => (i - 1 + suggestions.length) % suggestions.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (activeIdx >= 0) pick(suggestions[activeIdx])
      else {
        setOpen(false)
        onSearch()
      }
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  const num = (v: string | number) => (v === '' || v === 0 ? '' : String(v))

  const activeSources = form.sources.length ? form.sources : ALL_SOURCE_IDS
  // toggle üstünde rozet: kapalı panelde hangi ek filtrelerin aktif olduğu görünsün
  const extraCount = [form.minCost, form.maxMinuteWalk, form.buildYearAfter, form.minSize, form.maxSize, form.instantBooking ? 1 : 0, form.sources.length, form.preferenceKeys.length].filter(Boolean).length

  const openPrefs = () => {
    setPicked(new Set(form.preferenceKeys))
    setPrefOpen(true)
  }
  const togglePick = (key: string) => {
    setPicked((prev) => {
      const n = new Set(prev)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })
  }
  const closePrefs = () => {
    setPrefOpen(false)
    setPicked(new Set())
  }
  const clearPrefs = () => setPicked(new Set())
  const applyPrefs = () => {
    setPrefOpen(false)
    const next = { ...form, preferenceKeys: [...picked].filter((k) => ALL_PREFERENCE_KEYS.has(k)) }
    setPicked(new Set())
    onApply(next)
  }

  useEffect(() => {
    if (!prefOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePrefs()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [prefOpen])

  // dışarı tıklama ve Escape ile paneli kapat
  const moreRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!showMore) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (moreRef.current?.contains(t)) return
      if ((t as HTMLElement).closest?.('.more-filters-toggle')) return
      setShowMore(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowMore(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [showMore])
  const toggleSource = (id: SourceId) => {
    const next = activeSources.includes(id) ? activeSources.filter((s) => s !== id) : [...activeSources, id]
    onChange({ sources: next.length === ALL_SOURCE_IDS.length ? [] : next })
  }

  return (
    <div className="search-form-wrap">
      <form
        className="search-form"
        onSubmit={(e) => {
          e.preventDefault()
          setOpen(false)
          onSearch()
        }}
      >
        <div className="form-field" ref={wrapRef} style={{ flexGrow: 2, minWidth: 220 }}>
          <label htmlFor="q">Where are you going?</label>
          <input
            id="q"
            value={form.locationName}
            placeholder="e.g. Tokyo, Shibuya, Shinjuku"
            autoComplete="off"
            onChange={(e) => void onLocationInput(e.target.value)}
            onFocus={() => {
              if (suggestions.length) setOpen(true)
            }}
            onKeyDown={onKeyDown}
          />
          {open && suggestions.length > 0 && (
            <div className="autocomplete">
              {suggestions.map((s, i) => (
                <div
                  key={s.label}
                  className={`autocomplete-item${i === activeIdx ? ' active' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    pick(s)
                  }}
                  onMouseEnter={() => setActiveIdx(i)}
                >
                  <span className="pin">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 0 1 0-5 2.5 2.5 0 0 1 0 5z" />
                    </svg>
                  </span>
                  <span>{s.name}</span>
                  <span className="sub">{[s.city, s.state, s.country].filter(Boolean).join(', ')}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <Field label="Check-in">
          <input
            type="date"
            value={form.startDate}
            onChange={(e) => onChange({ startDate: e.target.value })}
          />
        </Field>
        <Field label="Check-out">
          <input
            type="date"
            value={form.endDate}
            onChange={(e) => onChange({ endDate: e.target.value })}
          />
        </Field>
        <Field label="Guests">
          <input
            type="number"
            min={1}
            value={num(form.numGuests)}
            placeholder="2"
            onChange={(e) => onChange({ numGuests: Number(e.target.value) || 1 })}
          />
        </Field>
        <Field label="Max rent /month (¥)">
          <input
            type="number"
            min={0}
            value={num(form.maxCost)}
            placeholder="180,000"
            onChange={(e) => onChange({ maxCost: Number(e.target.value) || 0 })}
          />
        </Field>
        <Field label="Sort">
          <select
            value={form.sort}
            onChange={(e) => onApply({ ...form, sort: e.target.value as SortKey })}
          >
            <option value="costAsc">Price: low to high</option>
            <option value="costDesc">Price: high to low</option>
            <option value="newest">Newest listed</option>
          </select>
        </Field>
        <button className="search-submit" type="submit" disabled={loading}>
          Search
        </button>
      </form>

      <div className="more-filters-row">
        <button type="button" className="more-filters-toggle" onClick={() => setShowMore((v) => !v)} aria-expanded={showMore}>
          <span>{showMore ? '−' : '+'}</span> More filters
          {extraCount > 0 && <span className="count">{extraCount}</span>}
        </button>
        <button type="button" className="more-filters-toggle" onClick={openPrefs} aria-expanded={prefOpen}>
          Preference filter
          {form.preferenceKeys.length > 0 && <span className="count">{form.preferenceKeys.length}</span>}
        </button>
      </div>

      {showMore && (
        <div className="more-filters" ref={moreRef} role="dialog" aria-label="More filters">
          <Field label="Min rent /night (¥)">
            <input
              type="number"
              min={0}
              value={num(form.minCost)}
              placeholder="0"
              onChange={(e) => onChange({ minCost: Number(e.target.value) || 0 })}
            />
          </Field>
          <Field label="Max walk from station (min)">
            <input
              type="number"
              min={0}
              value={num(form.maxMinuteWalk)}
              placeholder="10"
              onChange={(e) => onChange({ maxMinuteWalk: Number(e.target.value) || 0 })}
            />
          </Field>
          <Field label="Built after">
            <input
              type="number"
              min={1900}
              value={num(form.buildYearAfter)}
              placeholder="2006"
              onChange={(e) => onChange({ buildYearAfter: Number(e.target.value) || 0 })}
            />
          </Field>
          <Field label="Min size (m²)">
            <input
              type="number"
              min={0}
              value={num(form.minSize)}
              placeholder="0"
              onChange={(e) => onChange({ minSize: Number(e.target.value) || 0 })}
            />
          </Field>
          <Field label="Max size (m²)">
            <input
              type="number"
              min={0}
              value={num(form.maxSize)}
              placeholder="0"
              onChange={(e) => onChange({ maxSize: Number(e.target.value) || 0 })}
            />
          </Field>
          <Field label="Radius (km)">
            <input
              type="number"
              min={1}
              value={num(form.radius)}
              placeholder="20"
              onChange={(e) => onChange({ radius: Number(e.target.value) || 20 })}
            />
          </Field>
          <label className="instant-book-chip">
            <input
              type="checkbox"
              checked={form.instantBooking}
              onChange={(e) => onChange({ instantBooking: e.target.checked })}
            />
            Instant Book
          </label>
          <div className="sources-field">
            <label>Sources</label>
            <div className="source-chips">
              {SOURCES.map((s) => {
                const on = activeSources.includes(s.id)
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={`source-chip${on ? '' : ' off'}`}
                    onClick={() => toggleSource(s.id)}
                    aria-pressed={on}
                  >
                    <span className="dot" style={{ background: s.color }} />
                    {s.name}
                  </button>
                )
              })}
            </div>
            <div className="sources-hint">If no source is selected, all sources are searched.</div>
          </div>
          <div className="more-filters-actions">
            <button type="button" onClick={() => setShowMore(false)}>
              Close
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                setShowMore(false)
                onSearch()
              }}
            >
              Search
            </button>
          </div>
        </div>
      )}

      {prefOpen && (
        <div className="pref-overlay" onMouseDown={(e) => e.target === e.currentTarget && closePrefs()}>
          <div className="pref-modal" role="dialog" aria-modal="true" aria-label="Preference filter">
            <div className="pref-modal-head">
              <h2>Preference filter</h2>
              <button type="button" className="pref-close" onClick={closePrefs} aria-label="Close">
                ×
              </button>
            </div>
            <div className="pref-modal-body">
              {PREFERENCE_CATEGORIES.map((cat) => (
                <section className="pref-cat" key={cat.id}>
                  <h3>{cat.name}</h3>
                  <div className="pref-chips">
                    {cat.options.map((opt) => {
                      const on = picked.has(opt.key)
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          className={`pref-chip${on ? ' on' : ''}`}
                          aria-pressed={on}
                          onClick={() => togglePick(opt.key)}
                        >
                          {opt.name}
                        </button>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
            <div className="pref-modal-actions">
              <button type="button" className="pref-clear" onClick={clearPrefs}>
                Clear
              </button>
              <button type="button" className="pref-set" onClick={applyPrefs}>
                Set
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
