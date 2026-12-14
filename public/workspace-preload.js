(() => {
  if (!['/', '/v2', '/v2/'].includes(location.pathname)) return
  if (new URLSearchParams(location.search).get('section') === 'value-clock') return
  if (!document.createElement('link').relList.supports('modulepreload')) return

  for (const file of document.currentScript.dataset.assets.split(' ')) {
    const link = document.createElement('link')
    link.crossOrigin = ''
    if (file.endsWith('.css')) {
      link.rel = 'preload'
      link.as = 'style'
    } else {
      link.rel = 'modulepreload'
    }
    link.href = `/${file}`
    document.head.append(link)
  }
})()
