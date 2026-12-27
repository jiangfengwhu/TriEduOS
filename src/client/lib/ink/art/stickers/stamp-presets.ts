import { defineStickers } from '@/lib/ink/art/types'

export const stampPresets = defineStickers({
  'stamp-approved': { gen: 'stamp', text: 'Approved', shape: 'rect', ink: 'green', w: 160, h: 56, tilt: -4, sub: '* 03.14.26 *', tags: ['ok', 'accepted', 'signed off'] },
  'stamp-draft': { gen: 'stamp', text: 'Draft', shape: 'rect', ink: 'ink-you', w: 160, h: 56, tilt: 3, dashed: true, ghost: true, tags: ['wip', 'unfinished'] },
  'stamp-paid': { gen: 'stamp', text: 'Paid', shape: 'round', ink: 'green', w: 96, tilt: -8, ring: 'PAID IN FULL * THANK YOU * MAR 2026', stars: 2, tags: ['receipt', 'invoice', 'settled'] },
  'stamp-urgent': { gen: 'stamp', text: 'Urgent!!', shape: 'rect', ink: 'red', w: 160, h: 56, tilt: 5, ghost: true, wear: 1.3, tags: ['priority', 'asap', 'important'] },
  'stamp-received': { gen: 'stamp', text: 'Received', shape: 'rect', ink: 'ink-you', w: 160, h: 72, tilt: -2, sub: 'Mar 14 2026 - J.D.', tags: ['inbox', 'post', 'delivered'] },
  'stamp-void': { gen: 'stamp', text: 'Void', shape: 'void', ink: 'red', w: 160, h: 64, tilt: -18, wear: 1.7, tags: ['cancelled', 'invalid'] },
  'stamp-new': { gen: 'stamp', text: 'New', shape: 'burst', ink: 'ink', w: 96, tilt: 6, sub: 'issue', tags: ['fresh', 'latest'] },
  'stamp-member': { gen: 'stamp', text: 'Club', shape: 'round', ink: 'ink-you', w: 96, tilt: -6, ring: 'MEMBERS ONLY * MEMBERS ONLY * MEMBERS', sub: 'EST. 2026', stars: 2, tags: ['club', 'vip', 'subscriber'] },
})

export type StampPresetName = keyof typeof stampPresets
