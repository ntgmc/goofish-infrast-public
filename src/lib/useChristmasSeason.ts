import { useEffect, useState } from 'react'

function inSeason(now = new Date()) {
  return now.getMonth() === 11 && now.getDate() <= 30
}

export function useChristmasSeason() {
  const [season, setSeason] = useState(() => inSeason())

  useEffect(() => {
    let timer: number
    function refresh() {
      window.clearTimeout(timer)
      const now = new Date()
      setSeason(inSeason(now))
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime())
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [])

  return season
}
