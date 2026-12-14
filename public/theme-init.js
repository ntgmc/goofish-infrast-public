(() => {
  const systemTheme = () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  let theme
  let version = '2.5'

  try {
    const stored = localStorage.getItem('maatool-theme')
    theme = stored === 'light' || stored === 'dark' ? stored : systemTheme()
    const storedVersion = localStorage.getItem('maatool-ui-version')
    if (storedVersion === '3' || storedVersion === '3-alpha') version = storedVersion
  } catch {
    theme = systemTheme()
  }

  document.documentElement.dataset.uiVersion = version
  document.documentElement.classList.add(theme)
  document.documentElement.style.colorScheme = theme
})()
