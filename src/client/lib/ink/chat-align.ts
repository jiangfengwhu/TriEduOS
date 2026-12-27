"use client"

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import * as React from "react"

type ChatAlign = "start" | "end"

const ChatAlignContext = React.createContext<ChatAlign | undefined>(undefined)

function useChatAlign(): ChatAlign | undefined {
  return React.useContext(ChatAlignContext)
}

export { ChatAlignContext, useChatAlign }
export type { ChatAlign }
