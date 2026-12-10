import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The built page is still served by the web tier. JS and CSS are files on the
// origin, and the browser is supposed to ask the edge for them. This replaces
// the tags Vite emits with a small loader: try the edge, and if it does not
// answer, load the same paths from the origin. base './' keeps chunk imports
// relative to whichever of those hosts served the entry script.
function cdnLoader() {
  return {
    name: 'cdn-loader',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const scripts = []
        const styles = []
        let next = html.replace(/<link\b[^>]*rel="modulepreload"[^>]*>\s*/g, '')
        next = next.replace(/<script\b[^>]*type="module"[^>]*>\s*<\/script>\s*/g, (tag) => {
          const src = tag.match(/\ssrc="([^"]+)"/)
          if (src) scripts.push(src[1])
          return ''
        })
        next = next.replace(/<link\b[^>]*rel="stylesheet"[^>]*>\s*/g, (tag) => {
          const href = tag.match(/\shref="([^"]+)"/)
          if (href) styles.push(href[1])
          return ''
        })
        if (scripts.length === 0) return html

        const files = JSON.stringify({ scripts, styles })
        const loader = `<script>
(function () {
  var files = ${files};
  var edge = location.protocol + '//' + location.hostname + ':8081';
  var origin = location.protocol + '//' + location.hostname + ':8082';
  var picked = false;
  function strip(path) {
    return String(path).replace(/^\\.\\//, '').replace(/^\\//, '');
  }
  function load(base, tier) {
    if (tier === 'origin' && window.__ASSET_TIER__ === 'origin') return;
    window.__ASSET_BASE__ = base;
    window.__ASSET_TIER__ = tier;
    files.styles.forEach(function (path) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = base + '/' + strip(path);
      link.onerror = function () {
        if (tier === 'edge') load(origin, 'origin');
      };
      document.head.appendChild(link);
    });
    files.scripts.forEach(function (path) {
      var script = document.createElement('script');
      script.type = 'module';
      script.crossOrigin = 'anonymous';
      script.src = base + '/' + strip(path);
      script.onerror = function () {
        if (tier === 'edge') load(origin, 'origin');
      };
      document.body.appendChild(script);
    });
  }
  function pick(base, tier) {
    if (picked) return;
    picked = true;
    clearTimeout(timer);
    load(base, tier);
  }
  var timer = setTimeout(function () { pick(origin, 'origin'); }, 2500);
  fetch(edge + '/images/logo.png?v=1', { method: 'HEAD', mode: 'cors', cache: 'no-store' })
    .then(function (response) {
      if (!response.ok) throw new Error(String(response.status));
      pick(edge, 'edge');
    })
    .catch(function () {
      pick(origin, 'origin');
    });
})();
</script>`

        return next.replace('</body>', `    ${loader}\n  </body>`)
      },
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), cdnLoader()],
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/health': 'http://localhost:8080',
    },
  },
})
