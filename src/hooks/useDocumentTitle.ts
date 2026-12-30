"use client"

import { useEffect } from "react"

/**
 * Sets the browser tab title (also the suggested file name when printing to PDF) and restores it on unmount.
 * Next.js can stream the layout's metadata title in after this effect has run, so the title is re-applied
 * whenever something else changes it.
 */
export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return
    let previous = document.title
    const apply = () => {
      // Empty = the metadata title is not in the page yet; the observer calls again once it is.
      if (!document.title || document.title === title) return
      previous = document.title
      document.title = title
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      // Skip if Next.js already swapped its title: assigning then could leave a second <title> behind.
      if (document.title === title) document.title = previous
    }
  }, [title])
}
