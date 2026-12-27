"use client"

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import * as React from "react"

export const IconSizeContext = React.createContext<number | undefined>(undefined)

export const useIconSize = (): number | undefined => React.useContext(IconSizeContext)
