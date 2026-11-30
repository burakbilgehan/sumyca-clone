import { searchListings } from '../api'
import type { SourceAdapter, SourceSearchResult, UniversalListing } from './types'
import type { SearchFormState } from '../types'

export const SUMYCA_COLOR = '#14b8a6'

// API, page * itemsPerPage >= 1000 olunca 400 dönüyor. Daha derine inmek için fiyat imleci kullanılır:
// her 1000'lik dilimin sonunda son fiyattan (artan sıralamada minCost, azalanda maxCost) yeni bir dilim başlar,
// sınırdaki aynı fiyatlı ilanlar id ile ayıklanır.
const MAX_OFFSET = 1000

interface Cursor {
  /** mevcut dilimin başladığı (dış) sayfa */
  segStart: number
  /** mevcut dilimin fiyat sınırı (¥/gün); null = kullanıcının filtresi */
  bound: number | null
  lastCost: number | null
  seen: Set<string>
}

const cursors = new Map<string, Cursor>()

function toUniversal(listing: UniversalListing): UniversalListing {
  return { ...listing, source: 'sumyca', sourceName: 'Sumyca', sourceColor: SUMYCA_COLOR, sourceUrl: `https://www.sumyca.com/en/listings/${listing.id}` }
}

export const sumycaAdapter: SourceAdapter = {
  id: 'sumyca',
  name: 'Sumyca',
  color: SUMYCA_COLOR,
  perPage: 50,
  clientRadius: false,
  priceNote: 'all-inclusive (incl. utilities)',
  supports: { cost: true, size: true, walk: true, buildYear: true, guestsOver2: true, instant: true, preference: true },
  async search(form: SearchFormState, page: number): Promise<SourceSearchResult> {
    const key = JSON.stringify(form)
    if (page === 0) {
      // yeni arama: eski imleçleri bırak
      cursors.clear()
      cursors.set(key, { segStart: 0, bound: null, lastCost: null, seen: new Set() })
    }
    let c = cursors.get(key)
    if (!c) {
      c = { segStart: page, bound: null, lastCost: null, seen: new Set() }
      cursors.set(key, c)
    }

    const desc = form.sort === 'costDesc'
    let newSegment = false
    if ((page - c.segStart) * this.perPage >= MAX_OFFSET) {
      if (c.lastCost == null) return { listings: [], total: -1, hasMore: false }
      c.segStart = page
      c.bound = c.lastCost
      newSegment = true
    }

    const f: SearchFormState = { ...form }
    if (c.bound != null) {
      if (desc) f.maxCost = Math.min(form.maxCost || Infinity, Math.ceil(c.bound) * 30)
      else f.minCost = Math.max(form.minCost || 0, Math.floor(c.bound) * 30)
    }

    const res = await searchListings(f, page - c.segStart, this.perPage)
    const raw = (res.listingsWithRoomType ?? []).map((w) => w.listing as UniversalListing)
    if (raw.length > 0) c.lastCost = raw[raw.length - 1].totalDailyCost
    const fresh = raw.filter((l) => !c.seen.has(l.id))
    for (const l of fresh) c.seen.add(l.id)

    // tek bir fiyatta 1000'den fazla ilan varsa imleç ilerleyemez; sonsuz döngüye girme
    const stuck = newSegment && fresh.length === 0
    return { listings: fresh.map(toUniversal), total: -1, hasMore: raw.length >= this.perPage && !stuck }
  },
}
