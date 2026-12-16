(() => {
  const systemTheme = () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  let theme

  try {
    const stored = localStorage.getItem('maatool-theme')
    theme = stored === 'light' || stored === 'dark' ? stored : systemTheme()
  } catch {
    theme = systemTheme()
  }

  // The app restores the preferred version after checking this account's access.
  document.documentElement.dataset.uiVersion = '2.5'
  document.documentElement.classList.add(theme)
  document.documentElement.style.colorScheme = theme
})()
