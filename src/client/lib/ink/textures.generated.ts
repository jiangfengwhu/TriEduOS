export type GrainMaskKind = 'felt' | 'marker' | 'graphite' | 'waxy' | 'stamp'

export interface GrainTile {
  uri: string
  fallbackUri: string
  size: number
  density: number
  css: number
  bytes: number
  mean: number
}

export const GRAIN_TILES: Record<GrainMaskKind, GrainTile> = {
  felt: {
    uri: '/ink-textures/grain-felt.webp',
    fallbackUri: '/ink-textures/grain-felt.png',
    size: 224,
    density: 2,
    css: 112,
    bytes: 16144,
    mean: 0.897,
  },
  marker: {
    uri: '/ink-textures/grain-marker.webp',
    fallbackUri: '/ink-textures/grain-marker.png',
    size: 256,
    density: 2,
    css: 128,
    bytes: 19724,
    mean: 0.932,
  },
  graphite: {
    uri: '/ink-textures/grain-graphite.webp',
    fallbackUri: '/ink-textures/grain-graphite.png',
    size: 224,
    density: 2,
    css: 112,
    bytes: 12480,
    mean: 0.866,
  },
  waxy: {
    uri: '/ink-textures/grain-waxy.webp',
    fallbackUri: '/ink-textures/grain-waxy.png',
    size: 224,
    density: 2,
    css: 112,
    bytes: 9628,
    mean: 0.931,
  },
  stamp: {
    uri: '/ink-textures/grain-stamp.webp',
    fallbackUri: '/ink-textures/grain-stamp.png',
    size: 320,
    density: 2,
    css: 160,
    bytes: 10572,
    mean: 0.928,
  },
}
