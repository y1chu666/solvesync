package server

import (
	"crypto/sha256"
	"fmt"
	"net/http"
	"path"
	"strings"

	"github.com/y1chu666/solvesync/web"
)

var contentTypes = map[string]string{
	".html":  "text/html; charset=utf-8",
	".js":    "text/javascript; charset=utf-8",
	".mjs":   "text/javascript; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".json":  "application/json; charset=utf-8",
	".svg":   "image/svg+xml",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".gif":   "image/gif",
	".ico":   "image/x-icon",
	".webp":  "image/webp",
	".woff":  "font/woff",
	".woff2": "font/woff2",
	".txt":   "text/plain; charset=utf-8",
	".map":   "application/json; charset=utf-8",
}

func contentTypeFor(name string) string {
	if ct, ok := contentTypes[strings.ToLower(path.Ext(name))]; ok {
		return ct
	}
	return "application/octet-stream"
}

func readAsset(name string) ([]byte, bool) {

	switch name {
	case "index.html", "app.js", "style.css":
		name = "board/" + name
	case "dialog.js", "favicon.svg", "footer.css", "footer.js", "i18n.css", "i18n.js":
		name = "shared/" + name
	}
	data, err := web.Files.ReadFile(name)
	if err != nil {
		return nil, false
	}
	return data, true
}

// serveStatic 提供内嵌前端资源；未知非 API 路径回退到 index.html，以支持前端路由。
func serveStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusMethodNotAllowed)
		_, _ = w.Write([]byte("method not allowed"))
		return
	}
	cleaned := path.Clean("/" + r.URL.Path)
	asset := strings.TrimPrefix(cleaned, "/")
	data, ok := readAsset(asset)
	if !ok || cleaned == "/" {
		asset = "index.html"
		data, ok = readAsset(asset)
	}
	if !ok {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte("not found"))
		return
	}

	sum := sha256.Sum256(data)
	etag := fmt.Sprintf(`"%x"`, sum[:8])
	hdr := w.Header()
	hdr.Set("ETag", etag)
	hdr.Set("Cache-Control", "no-cache")
	hdr.Set("Content-Type", contentTypeFor(asset))
	if strings.TrimSpace(r.Header.Get("If-None-Match")) == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(data)
}
