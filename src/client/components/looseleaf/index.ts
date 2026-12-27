/**
 * TriEduOS Looseleaf Component Library (Phase 1B)
 *
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

// Phase 1 Backward-Compatible Primitives (upgraded with <svg data-ink>)
export {
  Paper,
  Fastener,
  PaperDefs,
  type PaperProps,
  type PaperVariant,
  type PaperElevation,
  type FastenerProps,
  type FastenerKind,
  type TapePlacement,
} from "./Paper";
export { IndexCard, type IndexCardProps, type IndexCardRibbon } from "./IndexCard";
export { StickyNote, type StickyNoteProps, type StickyNoteColor } from "./StickyNote";
export { Stamp, type StampProps, type StampTone } from "./Stamp";
export { FolderTab, type FolderTabProps } from "./FolderTab";
export { DividerRule, type DividerRuleProps } from "./DividerRule";

// Original Looseleaf Core Components
export { Desk, DeskObjects, type DeskProps, type DeskObjectsProps, type DeskObject } from "./Desk";
export {
  Notebook,
  NotebookPage,
  NotebookTitle,
  NotebookTurn,
  NotebookCover,
  NotebookCoverLabel,
  type NotebookProps,
  type NotebookPageProps,
  type NotebookTurnProps,
  type NotebookCoverProps,
} from "./Notebook";
export {
  Folder,
  FolderTabs,
  FolderTab as FolderPanelTab,
  FolderContent,
  type FolderProps,
  type FolderContentProps,
} from "./Folder";
export {
  Seal,
  sealVariantList,
  sealMarkList,
  type SealProps,
  type SealVariant,
  type SealMark,
} from "./Seal";
export {
  Corkboard,
  CorkboardNote,
  type CorkboardProps,
  type CorkboardNoteProps,
  type CorkboardValue,
  type NotePosition,
} from "./Corkboard";
export {
  FlipCard,
  FlipCardFront,
  FlipCardBack,
  FlipCardTrigger,
  useFlipCard,
  type FlipCardProps,
  type FlipCardTriggerProps,
} from "./FlipCard";
export {
  BubbleGroup,
  Bubble,
  BubbleContent,
  BubbleReactions,
  type BubbleShape,
  type BubblePen,
} from "./Bubble";
export { Tally } from "./Tally";
export {
  Ticket,
  TicketBody,
  TicketTitle,
  TicketDescription,
  TicketNumber,
  type TicketProps,
  type TicketStub,
} from "./Ticket";
export {
  PeelCorner,
  PeelCornerPage,
  PeelCornerUnder,
  usePeelCorner,
  type PeelCornerProps,
} from "./PeelCorner";
export { Doodle, type DoodleName } from "./Doodle";
export { Marker, MarkerIcon, MarkerContent, markerVariants } from "./Marker";
export { Highlight } from "./Highlight";
export { Tape, type TapeProps } from "./Tape";
export { Callout } from "./Callout";
export { Quote, QuoteText, QuoteAttribution } from "./Quote";
export { Arrow } from "./Arrow";
export { Handwritten } from "./Handwritten";
