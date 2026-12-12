(() => {
  const systemTheme = () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  let theme
  let version = '3'

  try {
    const stored = localStorage.getItem('maatool-theme')
    theme = stored === 'light' || stored === 'dark' ? stored : systemTheme()
    if (localStorage.getItem('maatool-ui-version') === '2.5') version = '2.5'
  } catch {
    theme = systemTheme()
  }

  document.documentElement.dataset.uiVersion = version
  document.documentElement.classList.add(theme)
  document.documentElement.style.colorScheme = theme
})()
