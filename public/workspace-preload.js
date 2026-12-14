(() => {
  if (!['/', '/v2', '/v2/'].includes(location.pathname)) return
  if (new URLSearchParams(location.search).get('section') === 'value-clock') return
  // React replaces the template on its first commit and may already have rendered.
  const startup = document.getElementById('workspace-startup')
  if (startup) startup.replaceWith(startup.content)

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
