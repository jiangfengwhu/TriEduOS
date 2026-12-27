/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import type { StickerDef } from '@client/lib/ink/art/types'
import { statusPointers } from '@client/lib/ink/art/stickers/status-pointers'
import { spaceWeather } from '@client/lib/ink/art/stickers/space-weather'
import { foodDrink } from '@client/lib/ink/art/stickers/food-drink'
import { officeDesk } from '@client/lib/ink/art/stickers/office-desk'
import { natureAnimals } from '@client/lib/ink/art/stickers/nature-animals'
import { facesCelebrate } from '@client/lib/ink/art/stickers/faces-celebrate'
import { badgesStamps } from '@client/lib/ink/art/stickers/badges-stamps'

export const stickerBatches = { statusPointers, spaceWeather, foodDrink, officeDesk, natureAnimals, facesCelebrate, badgesStamps } as const
export const stickers = { ...statusPointers, ...spaceWeather, ...foodDrink, ...officeDesk, ...natureAnimals, ...facesCelebrate, ...badgesStamps } satisfies Record<string, StickerDef>
export type StickerName = keyof typeof stickers
