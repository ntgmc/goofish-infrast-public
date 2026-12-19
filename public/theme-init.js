(() => {
  const systemTheme = () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  const now = new Date()
  const christmasSeason = now.getMonth() === 11 && now.getDate() >= 1 && now.getDate() <= 30
  let theme
  let skin = false

  try {
    const stored = localStorage.getItem('maatool-theme')
    theme = stored === 'light' || stored === 'dark' ? stored : systemTheme()
    skin = christmasSeason && localStorage.getItem('maatool-christmas-skin') !== 'off'
  } catch {
    theme = systemTheme()
  }

  // The app restores the preferred version after checking this account's access.
  document.documentElement.dataset.uiVersion = '2.5'
  if (skin) {
    // 圣诞皮肤以白雪为主，先按浅色语义应用，避免首屏闪一下深色。
    document.documentElement.classList.add('light')
    document.documentElement.classList.add('christmas')
  } else {
    document.documentElement.classList.add(theme)
  }
  document.documentElement.style.colorScheme = !skin && theme === 'dark' ? 'dark' : 'light'
})()
