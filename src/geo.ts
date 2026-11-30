import type { SearchFormState } from './types'

export type CityId = 'tokyo' | 'osaka' | 'sapporo' | 'singapore' | 'hongkong'

interface CityRegion {
  id: CityId
  /** şehir adı eşleşmesi (konum metni) */
  name: RegExp
  /** kabaca metropol alanı: [güney, batı, kuzey, doğu] */
  bbox: [number, number, number, number]
}

const CITY_REGIONS: CityRegion[] = [
  // Tokyo 23 ku + Tama + Kawasaki/Yokohama/Saitama/Chiba'nın yakın kısmı
  { id: 'tokyo', name: /tokyo|東京/i, bbox: [35.4, 139.2, 35.95, 140.1] },
  { id: 'osaka', name: /osaka|大阪/i, bbox: [34.45, 135.25, 34.9, 135.75] },
  { id: 'sapporo', name: /sapporo|札幌/i, bbox: [42.9, 141.1, 43.2, 141.55] },
  { id: 'singapore', name: /singapore/i, bbox: [1.15, 103.6, 1.48, 104.1] },
  { id: 'hongkong', name: /hong ?kong/i, bbox: [22.15, 113.8, 22.6, 114.45] },
]

export function cityAt(lat: number, lng: number): CityId | null {
  for (const r of CITY_REGIONS) {
    const [s, w, n, e] = r.bbox
    if (lat >= s && lat <= n && lng >= w && lng <= e) return r.id
  }
  return null
}

/**
 * Aramanın hangi şehirde olduğu: koordinat biliniyorsa (harita / autocomplete) ona göre,
 * yoksa konum metnindeki şehir adına göre. Kaynak adapter'ları kendi şehir kapsamlarını buna göre seçer.
 */
export function resolveCity(form: Pick<SearchFormState, 'locationName' | 'center'>): CityId | null {
  if (form.center) return cityAt(form.center.lat, form.center.lng)
  return CITY_REGIONS.find((r) => r.name.test(form.locationName))?.id ?? null
}
