package server

import (
	"encoding/json"
	"html/template"
	"net/http"
)

var setupPage = template.Must(template.New("setup").Parse(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SolveSync MCP</title>
<style>:root{color-scheme:light dark;font:16px/1.65 system-ui}main{max-width:38rem;margin:9vh auto;padding:1.5rem}textarea,button{box-sizing:border-box;padding:.8rem;border:1px solid #8491ab;border-radius:.6rem}textarea{width:100%;font:14px/1.6 monospace}button{background:#3156cf;color:white;font:inherit;cursor:pointer}small{color:#7185aa}</style>
<main><small>SolveSync · MCP</small>
{{if .Config}}<h1>保存配置 / Save configuration</h1>
<p>复制到自己的 MCP 客户端，替换旧配置。配置包含专属凭据，请勿分享或发给 Agent。</p>
<p>Replace your MCP configuration with this private JSON. Keep it out of chat.</p>
<textarea readonly rows="14">{{.Config}}</textarea>
<p>赛前告诉 Agent「认证比赛」，打开返回的链接完成绑定。换比赛时重复此步骤。</p>
<p>Before each contest, ask the agent to call <code>authenticate</code> and open the returned link.</p>
<form method="post"><input type="hidden" name="revoke" value="{{.Key}}"><button>撤销此配置 / Revoke</button></form>
{{else}}<h1>连接 SolveSync</h1><p>适用于支持自定义请求头的 MCP 客户端。每个客户端只需配置一次。</p>
<p>Generate a private configuration once per client. Custom HTTP headers are required.</p>
<form method="post"><button>生成 MCP 配置 / Generate JSON</button></form>{{end}}</main></html>`))

func (p *portal) deviceSetup(w http.ResponseWriter, r *http.Request, origin string) {
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	var page struct{ Config, Key string }
	switch r.Method {
	case http.MethodGet:
	case http.MethodPost:
		if r.Header.Get("Origin") != origin || http.NewCrossOriginProtection().Check(r) != nil {
			http.Error(w, "Forbidden", 403)
			return
		}
		if key := r.PostFormValue("revoke"); key != "" {
			_, err := p.db.Exec("DELETE FROM oauth_sessions WHERE client='device' AND issuer=? AND access=?", origin, hashToken(key))
			if err != nil {
				http.Error(w, "unavailable", 503)
				return
			}
			http.Redirect(w, r, "/mcp/setup", 303)
			return
		}
		page.Key = newOpaque()
		_, err := p.db.Exec("INSERT INTO oauth_sessions VALUES(?,?,'device',?,NULL,253402300799,253402300799)", newOpaque(), origin, hashToken(page.Key))
		if err != nil {
			http.Error(w, "unavailable", 503)
			return
		}
		config, _ := json.MarshalIndent(map[string]any{"mcpServers": map[string]any{"solvesync": map[string]any{"type": "http", "url": origin + "/mcp", "headers": map[string]string{"Authorization": "Bearer " + page.Key}}}}, "", "  ")
		page.Config = string(config)
	default:
		http.Error(w, "Method not allowed", 405)
		return
	}
	setupPage.Execute(w, page)
}
