import { useEffect, useMemo, useRef, useState } from 'react'
import { MapContainer, TileLayer, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet.markercluster'
import { haversineKm } from '../api'
import { compactYen, fmtYen, monthlyAmount, monthlySuffix } from '../price'
import { SOURCES } from '../sources'
import type { UniversalListing } from '../sources'
import { transitTimesFor, type TransitTimes } from '../transit'
import { TransitLayer } from './TransitLayer'
import { NeighborhoodLayer } from './NeighborhoodLayer'
import { LandmarkLayer } from './LandmarkLayer'
import type { QuoteResult } from '../types'

export interface MapEntry {
  listing: UniversalListing
  quote?: QuoteResult
}

export type FocusSource = 'list' | 'map'

export interface FocusTarget {
  id: string
  n: number
  /** list: bölge ölçeğine uç; map: kullanıcı zaten oradadır, haritayı oynatma */
  source: FocusSource
}

interface Props {
  entries: MapEntry[]
  hoveredId: string | null
  focus: FocusTarget | null
  fitKey: number
  searchingArea: boolean
  /** harita kullanıcı tarafından kaydırıldıkça/zoom yapıldıkça yeni bölgeyi otomatik ara */
  autoSearch: boolean
  onAutoSearchChange: (v: boolean) => void
  draining: boolean
  onHover: (id: string | null) => void
  onSelect: (id: string, source: FocusSource) => void
  onSearchArea: (lat: number, lng: number, radiusKm: number) => void
}

type MarkerRegistry = Map<string, L.Marker>
type ClusterGroup = L.MarkerClusterGroup

function transitGridHtml(times: TransitTimes | null): string {
  if (!times) return ''
  const chips = times.hubIds
    .map((id, i) => {
      const m = times.minutes[id]
      if (m == null) return ''
      return `<span class="transit-chip"><span class="transit-hub">${times.hubLabels[i] || id}</span><span class="transit-min">${m} min</span></span>`
    })
    .join('')
  return `<div class="transit-box"><div class="transit-title">Transit to hubs <span class="transit-est">(est.)</span></div><div class="transit-grid">${chips}</div></div>`
}

function popupHtml(e: MapEntry, times: TransitTimes | null): string {
  const { listing } = e
  const meta = [
    listing.layoutType,
    listing.size > 0 ? `${listing.size} m²` : '',
    listing.maxNumberOfGuests > 0 ? `${listing.maxNumberOfGuests} guests` : '',
  ]
    .filter(Boolean)
    .join('・')
  return `
    <div class="map-popup">
      <img src="${listing.mainImageThumbnailUrl || listing.mainImageUrl}" alt="" />
      <div class="meta-row">
        <span class="badge badge-source" style="background:${listing.sourceColor}">${listing.sourceName}</span>
        ${meta ? `<span>${meta}</span>` : ''}
      </div>
      <div class="name">${listing.name.replace(/"/g, '&quot;')}</div>
      <div class="price">${fmtYen(monthlyAmount(e))} <small>${monthlySuffix()}</small></div>
      ${transitGridHtml(times)}
      <a href="${listing.sourceUrl}" target="_blank" rel="noreferrer">View on ${listing.sourceName}</a>
    </div>`
}

function MapSetup({ clusterRef }: { clusterRef: React.MutableRefObject<ClusterGroup | null> }) {
  const map = useMap()
  useEffect(() => {
    const group = L.markerClusterGroup({
      maxClusterRadius: 55,
      showCoverageOnHover: false,
      disableClusteringAtZoom: 17,
      spiderfyOnMaxZoom: true,
      spiderfyOnEveryZoom: true,
      zoomToBoundsOnClick: false,
      iconCreateFunction: (cluster) =>
        L.divIcon({
          className: 'cluster-wrap',
          html: `<div class="marker-cluster">${cluster.getChildCount()}</div>`,
          iconSize: [34, 34],
          iconAnchor: [17, 17],
        }),
    })
    group.addTo(map)
    clusterRef.current = group
    return () => {
      map.removeLayer(group)
      clusterRef.current = null
    }
  }, [map, clusterRef])

  // panel boyutu değişince haritayı yeniden ölçeklendir
  useEffect(() => {
    const el = map.getContainer()
    const ro = new ResizeObserver(() => map.invalidateSize())
    ro.observe(el)
    return () => ro.disconnect()
  }, [map])

  return null
}

function FitBounds({ entries, fitKey }: { entries: MapEntry[]; fitKey: number }) {
  const map = useMap()
  const entriesRef = useRef(entries)
  useEffect(() => {
    entriesRef.current = entries
  }, [entries])
  useEffect(() => {
    const list = entriesRef.current
    if (list.length === 0) return
    const bounds = L.latLngBounds(list.map((e) => [e.listing.location.lat, e.listing.location.lng] as [number, number]))
    if (list.length === 1) {
      map.flyTo(bounds.getCenter(), 14, { duration: 0.8 })
    } else {
      map.flyToBounds(bounds, { padding: [40, 40], maxZoom: 14, duration: 0.8 })
    }
  }, [fitKey, map])
  return null
}

// Seçimde hedef zoom: ilçe/semt ölçeği; ilan kümedeyse spiderfy ile ayrıştırılır
const FOCUS_ZOOM = 13

// Marker cluster içindeyse zoom yapmak yerine kümeyi spiderfy et; böylece semt bağlamı kaybolmaz
function revealMarker(group: ClusterGroup, marker: L.Marker) {
  const parent = group.getVisibleParent(marker) as L.Marker | L.MarkerCluster | null
  if (!parent || parent === marker) {
    marker.openPopup()
    return
  }
  group.once('spiderfied', () => marker.openPopup())
  ;(parent as L.MarkerCluster).spiderfy()
}

function FocusHandler({
  focus,
  entries,
  draining,
  registryRef,
  clusterRef,
}: {
  focus: FocusTarget | null
  entries: MapEntry[]
  draining: boolean
  registryRef: React.MutableRefObject<MarkerRegistry>
  clusterRef: React.MutableRefObject<ClusterGroup | null>
}) {
  const map = useMap()
  const flyingRef = useRef(false)
  const drainingRef = useRef(draining)
  useEffect(() => {
    drainingRef.current = draining
  }, [draining])

  // Sayfalama sırasında gelen yeni marker'lar kümeyi yeniden kurup spider'ı ve popup'ı kapatır; seçimi geri getir.
  // Marker eklemek her zaman aktif spider'ı kapatır (markercluster addLayer => _unspiderfy), bu yüzden drain
  // devam ederken tekrar açmak sonsuz acil-kapan döngüsü yaratırdı; only re-reveal once draining settles.
  useEffect(() => {
    if (!focus) return
    const marker = registryRef.current.get(focus.id)
    const group = clusterRef.current
    if (!marker || !group || marker.isPopupOpen() || flyingRef.current) return
    if (drainingRef.current) return
    if (!map.getBounds().contains(marker.getLatLng())) return
    const t = window.setTimeout(() => {
      if (flyingRef.current || drainingRef.current || marker.isPopupOpen()) return
      revealMarker(group, marker)
    }, 50)
    return () => window.clearTimeout(t)
  }, [entries, focus, registryRef, clusterRef, map])

  useEffect(() => {
    if (!focus) return
    const marker = registryRef.current.get(focus.id)
    const group = clusterRef.current
    if (!marker || !group) return
    const reveal = () => {
      flyingRef.current = false
      revealMarker(group, marker)
    }

    // Haritadan tıklama: zoom ve konum olduğu gibi kalır, sadece popup açılır
    if (focus.source === 'map') {
      reveal()
      return
    }

    const target = marker.getLatLng()
    const zoom = FOCUS_ZOOM
    const alreadyThere = map.getZoom() === zoom && map.getCenter().distanceTo(target) < 5
    if (alreadyThere) {
      reveal()
      return
    }
    flyingRef.current = true
    map.once('moveend', reveal)
    map.flyTo(target, zoom, { duration: 0.7 })
    return () => {
      flyingRef.current = false
      map.off('moveend', reveal)
    }
  }, [focus, registryRef, clusterRef, map])
  return null
}

function SearchAreaControl({
  onSearchArea,
  searchingArea,
  autoSearch,
  onAutoSearchChange,
}: Pick<Props, 'onSearchArea' | 'searchingArea' | 'autoSearch' | 'onAutoSearchChange'>) {
  const map = useMap()
  const cbRef = useRef(onSearchArea)
  const autoRef = useRef(autoSearch)
  useEffect(() => {
    cbRef.current = onSearchArea
    autoRef.current = autoSearch
  }, [onSearchArea, autoSearch])

  const searchView = () => {
    const c = map.getCenter()
    const corner = map.getBounds().getNorthEast()
    const radiusKm = haversineKm(c.lat, c.lng, corner.lat, corner.lng)
    cbRef.current(c.lat, c.lng, Math.max(2, Math.round(radiusKm)))
  }
  const searchViewRef = useRef(searchView)
  useEffect(() => {
    searchViewRef.current = searchView
  })

  // Yalnızca kullanıcı hareketlerinde (sürükleme, tekerlek, pinch, zoom butonu, klavye) ara.
  // fitBounds/flyTo ve popup autoPan gibi programatik hareketler aramayı tetiklemez.
  useEffect(() => {
    const container = map.getContainer()
    let userMove = false
    let timer = 0
    const mark = () => {
      userMove = true
    }
    const markTouch = (e: TouchEvent) => {
      if (e.touches.length >= 2) userMove = true
    }
    const markZoomBtn = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.closest('.leaflet-control-zoom')) userMove = true
    }
    const markKey = (e: KeyboardEvent) => {
      if (['+', '-', '=', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) userMove = true
    }
    const onMoveStart = () => window.clearTimeout(timer)
    const onMoveEnd = () => {
      if (!userMove) return
      userMove = false
      if (!autoRef.current) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => searchViewRef.current(), 700)
    }
    map.on('dragstart', mark)
    map.on('dblclick', mark)
    map.on('movestart', onMoveStart)
    map.on('moveend', onMoveEnd)
    container.addEventListener('wheel', mark, { passive: true })
    container.addEventListener('touchstart', markTouch, { passive: true })
    container.addEventListener('click', markZoomBtn, true)
    container.addEventListener('keydown', markKey)
    return () => {
      window.clearTimeout(timer)
      map.off('dragstart', mark)
      map.off('dblclick', mark)
      map.off('movestart', onMoveStart)
      map.off('moveend', onMoveEnd)
      container.removeEventListener('wheel', mark)
      container.removeEventListener('touchstart', markTouch)
      container.removeEventListener('click', markZoomBtn, true)
      container.removeEventListener('keydown', markKey)
    }
  }, [map])

  // kontrol üzerindeki tıklama/sürükleme haritaya geçmesin
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ref.current) return
    L.DomEvent.disableClickPropagation(ref.current)
    L.DomEvent.disableScrollPropagation(ref.current)
  }, [])

  return (
    <div className="search-area-wrap" ref={ref}>
      <label className="search-area-auto">
        <input type="checkbox" checked={autoSearch} onChange={(e) => onAutoSearchChange(e.target.checked)} />
        Search as I move the map
      </label>
      {(!autoSearch || searchingArea) && (
        <button className={`search-area-btn${searchingArea ? ' loading' : ''}`} type="button" onClick={searchView}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <path d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z" />
          </svg>
          {searchingArea ? 'Searching...' : 'Search this area'}
        </button>
      )}
    </div>
  )
}

function priceIconHtml(amount: number, color: string): string {
  return `<div class="price-marker" style="background:${color}">${compactYen(amount)}</div>`
}

function MarkersLayer({
  entries,
  hoveredId,
  onHover,
  onSelect,
  registryRef,
  clusterRef,
  timesMap,
}: {
  entries: MapEntry[]
  hoveredId: string | null
  onHover: (id: string | null) => void
  onSelect: (id: string, source: FocusSource) => void
  registryRef: React.MutableRefObject<MarkerRegistry>
  clusterRef: React.MutableRefObject<ClusterGroup | null>
  timesMap: Record<string, TransitTimes | null>
}) {
  const priceIcon = useMemo(
    () =>
      L.divIcon({
        className: 'price-marker-wrap',
        html: priceIconHtml(0, '#999'),
        iconSize: [110, 26],
        iconAnchor: [55, 34],
      }),
    [],
  )

  useEffect(() => {
    const group = clusterRef.current
    if (!group) return
    const markers = registryRef.current
    const seen = new Set<string>()
    const pending: L.Marker[] = []

    for (const e of entries) {
      seen.add(e.listing.id)
      let marker = markers.get(e.listing.id)
      if (!marker) {
        marker = L.marker([e.listing.location.lat, e.listing.location.lng], { icon: priceIcon, riseOnHover: false })
        marker.on('mouseover', () => onHover(e.listing.id))
        marker.on('mouseout', () => onHover(null))
        marker.on('click', () => onSelect(e.listing.id, 'map'))
        markers.set(e.listing.id, marker)
        pending.push(marker)
      }
      const icon = L.divIcon({
        className: 'price-marker-wrap',
        html: priceIconHtml(monthlyAmount(e), e.listing.sourceColor),
        iconSize: [110, 26],
        iconAnchor: [55, 34],
      })
      marker.setIcon(icon)
      // içerik değişmediyse yeniden bağlama; bindPopup açık popup'ı kapatır ve sayfa yüklenirken seçimi düşürür
      const html = popupHtml(e, timesMap[e.listing.id])
      if (marker.getPopup()?.getContent() !== html) {
        marker.bindPopup(html, {
          minWidth: 230,
          maxWidth: 280,
          closeButton: true,
          closeOnClick: true,
        })
      }
    }

    // markercluster her addLayer'da aktif spider'ı kapatır; yeni marker'ları tek seferde ekleyerek
    // drain sırasındaki gereksiz acil-kapan titreşimlerini bir kerede toplama
    if (pending.length > 0) group.addLayers(pending)

    for (const [id, marker] of markers) {
      if (!seen.has(id)) {
        group.removeLayer(marker)
        markers.delete(id)
      }
    }
  }, [entries, priceIcon, onHover, onSelect, registryRef, clusterRef, timesMap])

  useEffect(() => {
    for (const [id, marker] of registryRef.current) {
      const pill = marker.getElement()?.querySelector('.price-marker') as HTMLElement | null
      if (pill) pill.classList.toggle('hovered', id === hoveredId)
    }
  }, [hoveredId, registryRef])

  return null
}

export function MapView({ entries, hoveredId, focus, fitKey, searchingArea, autoSearch, onAutoSearchChange, draining, onHover, onSelect, onSearchArea }: Props) {
  const registryRef = useRef<MarkerRegistry>(new Map())
  const clusterRef = useRef<ClusterGroup | null>(null)
  const [timesMap, setTimesMap] = useState<Record<string, TransitTimes | null>>({})

  // baloncuk içindeki metro süreleri için her ilanın transit verisini yükle (kartlarla paylaşılan önbellek)
  useEffect(() => {
    let alive = true
    const pending = entries.map((e) => transitTimesFor(e.listing).then((t) => [e.listing.id, t ?? null] as const))
    Promise.all(pending).then((rs) => {
      if (!alive) return
      setTimesMap((prev) => {
        let changed = false
        const next = { ...prev }
        for (const [id, t] of rs) {
          if ((next[id] ?? null) !== t) {
            next[id] = t
            changed = true
          }
        }
        return changed ? next : prev
      })
    })
    return () => {
      alive = false
    }
  }, [entries])

  const center: [number, number] = entries.length > 0 ? [entries[0].listing.location.lat, entries[0].listing.location.lng] : [35.6812, 139.7671]
  return (
    <div className="map-root">
      <MapContainer center={center} zoom={13} scrollWheelZoom={true} zoomSnap={0.5} zoomDelta={0.5} wheelPxPerZoomLevel={90} style={{ width: '100%', height: '100%' }}>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          maxZoom={19}
        />
        <MapSetup clusterRef={clusterRef} />
        <FitBounds entries={entries} fitKey={fitKey} />
        <NeighborhoodLayer />
        <LandmarkLayer />
        <TransitLayer />
        <MarkersLayer entries={entries} hoveredId={hoveredId} onHover={onHover} onSelect={onSelect} registryRef={registryRef} clusterRef={clusterRef} timesMap={timesMap} />
        <FocusHandler focus={focus} entries={entries} draining={draining} registryRef={registryRef} clusterRef={clusterRef} />
        <SearchAreaControl onSearchArea={onSearchArea} searchingArea={searchingArea} autoSearch={autoSearch} onAutoSearchChange={onAutoSearchChange} />
      </MapContainer>
      <div className="map-legend">
        <span className="legend-sources">
          {SOURCES.filter((s) => entries.some((e) => e.listing.source === s.id)).map((s) => (
            <span key={s.id} className="legend-source">
              <span className="legend-dot" style={{ background: s.color }} />
              {s.name}
            </span>
          ))}
        </span>
        <span>Map © OpenStreetMap</span>
      </div>
    </div>
  )
}
