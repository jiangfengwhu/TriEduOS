/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */
import { defineRecipe } from '@client/lib/ink/recipes'
import { drawFieldFrame } from '@client/lib/ink/recipes/field-frame-ink'

export interface TextareaParams {
  disabled?: boolean
  invalid?: boolean
  readOnly?: boolean
  ruled?: boolean
  lineHeight?: number
  ruleTop?: number
  grip?: boolean
}

export const textareaRecipe = defineRecipe<TextareaParams>({
  id: 'textarea',
  kind: 'field',
  layers: ['rest', 'hover', 'focus', 'invalid', 'disabled'],
  lazy: ['focus', 'hover'],
  pad: 12,
  draw(ink, box, params, ctx) {
    drawFieldFrame(ink, box, { ...params, multiline: true }, ctx)
  },
})
