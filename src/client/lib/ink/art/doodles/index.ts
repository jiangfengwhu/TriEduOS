/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import type { ArtDef } from '@client/lib/ink/art/types'
import { nature } from '@client/lib/ink/art/doodles/nature'
import { things } from '@client/lib/ink/art/doodles/things'
import { marks } from '@client/lib/ink/art/doodles/marks'

export const doodleBatches = { nature, things, marks } as const
export const doodles = { ...nature, ...things, ...marks } satisfies Record<string, ArtDef>
export type DoodleName = keyof typeof doodles
